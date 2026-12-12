<script>
  /* Comms — the SMS cockpit, rebuilt on the v3 deck language.
   *
   * Layout: an unboxed command band (identity + headline metrics + search +
   * folder pills + smart-blast chips) over a three-panel Atlas deck:
   *   ThreadList · ConversationPane · ContextRail  (lib/comms/*)
   *
   * The route owns shared state (folder, search, sort, selection, mobile
   * pane), the thread filtering, the client/lead context derives, keyboard
   * shortcuts, and the new-message modal. Messaging logic (comms.svelte.js —
   * subscriptions, sendSMS, thread mutations) is untouched.
   */
  import { onMount, onDestroy, tick } from 'svelte';
  import {
    comms, startThreadsSubscription, startEmailSubscription, selectThread,
    formatPhone, pinThread, snoozeThread, archiveThread,
    markResolved, sendSMS, handoffSentence, inAppTexting, renderTemplate, getTemplates,
    phoneMatches, normalizePhone, threadIdForPhone,
    // READ STATE. selectThread zeroes a thread's unread counters when the
    // SELECTION changes; a text that lands while the conversation is already
    // open changes nothing, so the row dot, the folder count and the Unread
    // vital all stayed wrong while the operator was reading the message. This
    // is the same write without the selection, called from the effect below.
    markThreadRead,
    // The staged compose — a draft handed over from another surface (the
    // chase queue, a drill's "text them") that this route replays into the
    // composer instead of putting it on the clipboard.
    takeStagedCompose,
    // A first message to a number with no thread yet: create the doc, then
    // open it. The 400ms guess it replaces showed the empty pane over a
    // message that had already been sent.
    ensureThreadForPhone
  } from '../lib/comms.svelte.js';
  // CONSENT, one rule. The composer, the chase queue, the drills and this
  // route's new-message modal all refuse on the same reading of the same
  // three stamps — thread doc, CRM card, and a STOP recorded on the number
  // under a different card.
  import { consentOf, consentSentence, reachOf } from '../lib/consent.js';
  import NoNumber from '../lib/comms/NoNumber.svelte';
  // Per-device drafts. ConversationPane writes them; the inbox is the only
  // place you can see one you left behind on a thread you are not in.
  import { draftsIndex } from '../lib/comms/drafts.js';
  // The app's one error voice. Anything that can be refused and is NOT a send
  // gets its sentence from here rather than printing what Firestore said.
  import { actionFailed } from '../lib/firestore.js';
  // The sandbox flag, for exactly one line: the cold-text path below creates a
  // thread DOC, and the sandbox never touches the production project.
  import { DEMO } from '../lib/demo.js';
  import EmailDeck from '../lib/comms/EmailDeck.svelte';
  import TriageDeck from '../lib/comms/TriageDeck.svelte';
  import { route, navigate } from '../lib/router.svelte.js';
  import { store, canManage, patchData } from '../lib/store.svelte.js';
  import { money, moneyExact, fmtTime, invoiceDue, quoteValue, todayISO, relativeDay, recentPaymentFor, greetClient, colorFor, initials } from '../lib/format.js';
  import { isInvoicePaid, isJobDone } from '../lib/pay.js';
  // ONE phone key in the app (forms.js owns the rule). A thread is matched to
  // a campaign roster on the NUMBER, never on the card id: a STOP, a blast and
  // a reply are all about the phone, and an unmatched thread has nothing else.
  import { phoneKey } from '../lib/forms.js';
  // READ-ONLY into the campaigns module — the delivery ladder has exactly one
  // reader in this app and it is `outcomeMeta`. Nothing here writes a campaign,
  // runs one, or touches the send lock; this route only asks what a recipient's
  // outcome character MEANT.
  import { outcomeMeta } from '../lib/campaigns.svelte.js';
  // READ-ONLY, again: the send lease is the only evidence in the app that a
  // blast is going out RIGHT NOW. Nothing here acquires it, refreshes it or
  // clears it — this route asks whose run is in flight so the inbox can say
  // so, and offers one way into the record.
  import { readSendLease } from '../lib/campaigns.svelte.js';
  import * as campaignsApi from '../lib/campaigns.svelte.js';
  import { openClient, openLead, openCampaign, drillConsumedBack } from '../lib/drills.svelte.js';
  // The app's one haptic grammar (8 crossing, 10 committing, 12 holding). The
  // bulk bar used to spell its own 10 out, which is how two commits in one
  // app start feeling different under the thumb.
  import { haptic, HAPTIC } from '../lib/haptics.js';
  import QuickScheduleModal from '../lib/QuickScheduleModal.svelte';
  // Identity seam (lib/business.js, a leaf module — cycle-safe): the new-message
  // placeholder examples the owner's own sign-on rather than hard-coding the
  // current operator. Both resolvers fall back to today's compiled literals,
  // so the placeholder reads byte-identical for the current business.
  import { ownerFirstName, businessName, examplePhone } from '../lib/business.js';
  import {
    isUnresponded, ts,
    stickToBottom, keyboardInset, keepActiveInView, swipeBack,
    // The triage core — pure, and the only place the inbox's order is
    // written down. See ui.js §TRIAGE and v2/scripts/inbox-triage.test.mjs.
    campaignMembership, threadSignals, rankThread, orderThreads, threadState,
    // The elapsed-span vocabulary the rows already speak (45s / 12m / 3h /
    // 5d). The run strip reuses it rather than inventing a second one.
    shortAge
  } from '../lib/comms/ui.js';
  import { threadInsight, claimsPaid } from '../lib/comms/smartParse.js';
  import ThreadList from '../lib/comms/ThreadList.svelte';
  import ConversationPane from '../lib/comms/ConversationPane.svelte';
  import ContextRail from '../lib/comms/ContextRail.svelte';
  import TemplatesEditor from '../lib/TemplatesEditor.svelte';
  import Icon from '../lib/Icon.svelte';
  import Button from '../lib/Button.svelte';
  import Modal from '../lib/Modal.svelte';
  import { autofocus } from '../lib/actions.js';
  import { toast } from '../lib/toast.svelte.js';

  function onTemplatesOpen() { templatesEditorOpen = true; }

  // Deep-link support: /comms?t=<threadId> jumps straight to that thread
  // (used by SMS forward notifications and the in-app inbound toast).
  let pendingDeepLink = $state(null);
  function readDeepLinkParam() {
    const params = new URLSearchParams((location.hash.split('?')[1] || ''));
    return params.get('t');
  }
  function maybeOpenDeepLink() {
    // ?f=<folder> jumps straight to a folder (Dashboard's "texts to book"
    // card links to #/comms?f=action).
    const params = new URLSearchParams((location.hash.split('?')[1] || ''));
    const f = params.get('f');
    if (f && FOLDERS.some(x => x.key === f)) setFolder(f);
    // &cmp=<campaignId> — arrive already knowing which blast sent you here.
    const cmp = params.get('cmp');
    pendingWave = cmp || null;
    const t = readDeepLinkParam();
    if (!t) { pendingDeepLink = null; return; }
    if (comms.threadsLoadState === 'ready' && comms.threads.some(x => x.id === t)) {
      selectThread(t);
      pendingDeepLink = null;
      openConvo();
      replayStaged(t);
    } else {
      pendingDeepLink = t;
    }
  }
  // When threads arrive after a deep-link request, replay it.
  $effect(() => {
    if (!pendingDeepLink) return;
    if (comms.threadsLoadState === 'ready' && comms.threads.some(x => x.id === pendingDeepLink)) {
      const t = pendingDeepLink;
      pendingDeepLink = null;
      selectThread(t);
      openConvo();
      // The staged compose survives the wait for the threads snapshot: the
      // surface that handed it over is long gone by the time the deep link
      // can be replayed.
      replayStaged(t);
    }
  });
  onMount(() => {
    // ── ROLE GUARD ──────────────────────────────────────────────────────
    // Comms is every customer SMS and email thread in the business. The
    // palette already refused to list it for a non-manager
    // (CommandPalette:89) while the route itself stayed open, so a hidden
    // row was the only thing standing between a cleaner account and the
    // whole message archive. Bounce BEFORE the subscriptions start — the
    // guard must not be the thing that opens a Firestore listener onto data
    // this account may not read. Same shape as Contractors.svelte:49.
    if (!canManage()) { navigate('/dashboard'); return; }
    startThreadsSubscription();
    startEmailSubscription();
    window.addEventListener('keydown', onKey);
    window.addEventListener('templates:open', onTemplatesOpen);
    // Phone = single-pane push/pop. One media query drives every behavioural
    // difference (inert panes, history entries, swipe-back) so the layout
    // breakpoint and the interaction model can never disagree. Resolved BEFORE
    // the deep link runs — a cold-boot ?t= link opens a conversation, and that
    // has to get its history entry like any other open.
    try {
      phoneMq = window.matchMedia('(max-width: 900px)');
      isPhone = phoneMq.matches;
      phoneMq.addEventListener('change', onPhoneChange);
    } catch (_) {}
    // Android's back button / gesture must pop the conversation, not leave
    // Comms. We push one synthetic entry when a thread opens (see openConvo).
    window.addEventListener('popstate', onPopState);
    maybeOpenDeepLink();
    window.addEventListener('hashchange', maybeOpenDeepLink);
    // Coming BACK to the tab with a conversation open: the read rule's first
    // condition just changed, and nothing reactive can see it.
    document.addEventListener('visibilitychange', markOpenThreadRead);
    // Drafts are per device and live in localStorage, so they have exactly
    // two ways to change: this tab wrote one (the composer's 'comms:draft'
    // event) or another tab did ('storage').
    readDrafts();
    window.addEventListener('storage', readDrafts);
    window.addEventListener('comms:draft', readDrafts);
    // Radar clock — age chips + lane membership are time-derived, so a slow
    // tick lets threads cross their thresholds while the tab sits idle.
    radarTimer = setInterval(() => { radarClock = Date.now(); }, 30_000);
  });
  onDestroy(() => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('templates:open', onTemplatesOpen);
    window.removeEventListener('hashchange', maybeOpenDeepLink);
    window.removeEventListener('popstate', onPopState);
    try { document.removeEventListener('visibilitychange', markOpenThreadRead); } catch (_) {}
    window.removeEventListener('storage', readDrafts);
    window.removeEventListener('comms:draft', readDrafts);
    try { phoneMq?.removeEventListener('change', onPhoneChange); } catch (_) {}
    // Leaving the route with a thread open: forget our history entry rather
    // than firing history.back() at a user who just tapped a nav link.
    convoEntry = false;
    backPending = false;
    // The chrome contract is ours to clean up: leaving the route with a
    // conversation open must not leave the topbar and tab bar hidden.
    try { document.body.classList.remove('comms-convo'); } catch (_) {}
    clearInterval(radarTimer);
  });

  // ─────────────── State ───────────────
  let activeFolder = $state('inbox');
  // The phone's folder sheet. See .folder-pick for why the rail is not the
  // phone control.
  let folderSheet = $state(false);
  // Phone only: whether the search field is open. Desktop ignores it — the
  // field is always shown there, so this never gates it above 720px.
  let phoneSearch = $state(false);
  // The one place the folder ever changes — clearing the bulk selection here
  // (instead of a state-writing $effect) keeps stale selections from
  // surviving a folder jump, whatever triggered it.
  function setFolder(key) {
    if (activeFolder === key) return;
    activeFolder = key;
    selectedIds = new Set();
  }
  // ?f=<folder> deep link — reactive on route.query so it works on cold
  // boot, in-app navigation and hashchange alike (the onMount-only reader
  // raced lazy-route mount ordering and lost intermittently).
  $effect(() => {
    const f = route.query?.f;
    if (f && FOLDERS.some(x => x.key === f) && activeFolder !== f) setFolder(f);
  });
  // ─────────────── Mobile single-pane navigation ───────────────
  // 'threads' (list) | 'convo' (conversation). On desktop the deck shows both
  // at once so this is inert.
  //
  // The phone model is a real push/pop, not a display swap:
  //   • both panes stay MOUNTED and laid out (the list keeps its scroll
  //     offset — `display:none` would reset it to the top every time);
  //   • the pane leaving translates out, the pane arriving translates in;
  //   • the one you can't see is `inert`, so it can't be tabbed into or
  //     read by a screen reader and can't swallow a tap;
  //   • opening a thread pushes a history entry, so the system back button /
  //     gesture pops back to the list instead of leaving Comms.
  let mobilePane = $state('threads');
  let isPhone = $state(false);
  let phoneMq = null;
  let convoEntry = false;      // we own a synthetic history entry for the open thread
  let backPending = false;     // a history.back() WE fired is still in flight
  let threadsCellEl = $state(null);
  let convoCellEl = $state(null);

  function onPhoneChange(e) {
    isPhone = e.matches;
    // Back on the desktop deck: both panes are visible, so any half-finished
    // phone navigation state has to be cleared or a cell stays inert.
    if (!isPhone) { mobilePane = 'threads'; convoEntry = false; }
  }

  function openConvo() {
    // Nothing to push to — an empty conversation pane is not a destination.
    if (!comms.activeThreadId || mobilePane === 'convo') return;
    mobilePane = 'convo';
    if (!isPhone || convoEntry) return;
    // Same URL, one extra entry — the hash router treats it as a no-op page,
    // so nothing re-renders and no drill closes.
    try { history.pushState({ cwcComms: 'convo' }, ''); convoEntry = true; } catch (_) {}
  }
  // fromPop = the browser already unwound the entry for us.
  // The pane flips IMMEDIATELY either way — the back affordance must never
  // wait on a history round-trip to feel like it worked.
  // The tab bar's "you are already here" tap (Shell.go): with a conversation
  // up on a phone, back to the list — the way Messages does. Otherwise the
  // event falls through and Shell scrolls the list to its top.
  $effect(() => {
    const onRetap = (e) => {
      if (e?.detail?.path !== '/comms') return;
      if (isPhone && mobilePane === 'convo') { e.preventDefault(); backToThreads(); }
    };
    window.addEventListener('tab:retap', onRetap);
    return () => window.removeEventListener('tab:retap', onRetap);
  });
  function backToThreads(fromPop = false) {
    // Coming back to the list is when it may re-sort (see holdOrder).
    listEpoch++;
    // The keyboard belongs to the conversation. Popping back to the list
    // with the composer (or the in-thread search) still focused left the
    // keyboard standing over a pane that has nothing to type into — the
    // focused field is about to go `inert`, and not every browser blurs an
    // inert subtree on its own. Blur first: keyboard and pane leave together.
    if (isPhone) {
      try {
        const ae = document.activeElement;
        if (ae && convoCellEl?.contains?.(ae)) ae.blur();
      } catch (_) {}
    }
    mobilePane = 'threads';
    if (fromPop) { convoEntry = false; backPending = false; return; }
    if (convoEntry) {
      convoEntry = false;
      backPending = true;
      try { history.back(); } catch (_) { backPending = false; }
    }
  }
  function onPopState() {
    // A DRILL ATE THIS BACK. Drills are full-screen sheets that push their own
    // history entry, and closing one pops it — which used to arrive here as
    // well, so one Back press closed the drill AND the conversation under it.
    // drills.svelte.js publishes the fact for 300ms; this is the only place
    // that has to ask.
    if (drillConsumedBack()) return;
    // WE ARE STILL STANDING ON OUR OWN ENTRY. The conversation pushed one
    // stamped entry; landing back on it means the thing that popped was
    // stacked ABOVE the conversation, not the conversation itself. Closing
    // the pane here is the same double-close in a different order.
    if (history.state && history.state.cwcComms) return;
    // The landing of our own history.back() — already handled.
    if (backPending) { backPending = false; return; }
    if (!convoEntry) return;
    backToThreads(true);
  }
  // Open a thread — the ONE path, so selection, pane and history never drift.
  // A STAGED COMPOSE rides along: another surface (a drill's "text them", the
  // chase queue) can hand this route the words it wants in the box instead of
  // putting them on the clipboard and hoping. Taken once, then gone — a draft
  // that reappears on the next visit is a draft nobody asked for.
  function openThread(id) {
    selectThread(id);
    openConvo();
    replayStaged(id);
  }
  function replayStaged(id) {
    const staged = takeStagedCompose(id);
    if (staged) tick().then(() => convoPane?.prefillCompose(staged));
  }

  // ─────────── Chrome contract: body.comms-convo ───────────
  // A phone conversation earns the WHOLE viewport. The Shell consumes this
  // class (Shell.svelte — `.comms-convo .topbar/.bottom-nav { display:none }`);
  // this route is the only thing that sets it. Contract, not a shared edit:
  // nothing here reads Shell, nothing in Shell reads this route.
  $effect(() => {
    const on = isPhone && mobilePane === 'convo';
    try { document.body.classList.toggle('comms-convo', on); } catch (_) {}
  });

  // ─────────── Command band lift (phone) ───────────
  // The ~150px band is the LIST screen's header, not furniture: title, vitals,
  // search and the action row ride the list's own scroll away, and the folder
  // rail stays (it is the only part you steer with). CSS-first would be a
  // sticky rail inside a scrolling root — but on a phone the root does not
  // scroll (the thread list is its own scroller), so the rail has nothing to
  // stick to. The documented fallback: the list scroller drives the lift.
  let bandLifted = $state(false);
  let bandEl = $state(null);
  function onListScroll(top, room = 0) {
    if (!isPhone) { if (bandLifted) bandLifted = false; return; }
    // Never fold a field the user is typing in out from under them.
    if (bandLifted === false && bandEl && document.activeElement &&
        bandEl.contains(document.activeElement)) return;
    // Hysteresis: fold past 24px, restore only back at the very top, so a
    // one-pixel jitter can never flap the header. `room` is the list's
    // remaining scroll: folding hands ~100px BACK to the list, so a list with
    // less than that to give would clamp to the top and bounce the header
    // straight open again — it stays put instead.
    if (!bandLifted && top > 24 && room > 120) bandLifted = true;
    else if (bandLifted && top < 6) bandLifted = false;
  }
  // Leaving the list screen (or the phone layout) hands the band back.
  $effect(() => {
    if ((!isPhone || mobilePane !== 'threads') && bandLifted) bandLifted = false;
  });

  let q = $state('');
  let density = $state('comfy');           // comfy | compact
  // DEFAULT = priority. "Recent first" answers "what happened last", which is
  // not the question the inbox is for. Priority answers "who needs me, in what
  // order" — and every row it lifts says why in words (ui.js §TRIAGE). The
  // three chronological orders stay one tap away in the pane header.
  // The four orders, for the phone's sheet (the desk keeps the list's own menu).
  const SORTS = [
    { key: 'priority', label: 'Who needs you first', short: 'who needs you', icon: 'flag' },
    { key: 'recent',   label: 'Newest first',        short: 'newest',        icon: 'clock' },
    { key: 'unread',   label: 'Unread first',        short: 'unread',        icon: 'messages' },
    { key: 'name',     label: 'By name',             short: 'by name',       icon: 'clients' }
  ];
  let sortMode = $state('priority');       // priority | recent | name | unread
  let selectedIds = $state(new Set());     // bulk-select

  /* ───────── UNSENT DRAFTS, VISIBLE FROM THE LIST ─────────
     The composer has always kept what you typed per thread (lib/comms/
     drafts.js, localStorage), and nothing outside the composer could see one.
     So a half-written reply to the customer you got distracted from looked,
     from the inbox, exactly like a thread you had never touched. One marker on
     the row closes that. Per device by nature — a draft is text on THIS phone,
     not a record, and it is never sent by anything but a person. */
  let drafts = $state({});
  function readDrafts() { drafts = draftsIndex(); }

  let searchEl = $state(null);             // band search input ('/' shortcut)
  let threadListApi = $state(null);        // ThreadList instance — focusFirst()
  let convoPane = $state(null);            // ConversationPane instance
  let templatesEditorOpen = $state(false);

  // ─────────────── Folders ───────────────
  const FOLDERS = [
    { key: 'inbox',     label: 'Inbox',     icon: 'inbox' },
    { key: 'action',    label: 'Needs action', icon: 'flag' },
    { key: 'email',     label: 'Email',     icon: 'mail' },
    { key: 'unread',    label: 'Unread',    icon: 'bell' },
    { key: 'pinned',    label: 'Pinned',    icon: 'pin' },
    { key: 'unmatched', label: 'New numbers', icon: 'phone' },   // a number with no record yet
    { key: 'clients',   label: 'Clients',   icon: 'client' },
    { key: 'leads',     label: 'Leads',     icon: 'leads' },
    { key: 'scheduled', label: 'Scheduled', icon: 'clock' },
    { key: 'snoozed',   label: 'Snoozed',   icon: 'snooze' },
    { key: 'archived',  label: 'Archived',  icon: 'archive' }
  ];

  const PRIMARY_FOLDERS = ['inbox', 'action', 'unread', 'email'];

  function inFolder(t, folder) {
    if (folder === 'archived')  return !!t.archived;
    if (t.archived) return false;
    if (folder === 'inbox')     return true;
    // Action = the work queue: threads whose LAST inbound text is asking
    // for something (a date, a booking, a reschedule, a price).
    if (folder === 'action')    return !!threadInsight(t);
    // Email is its own deck (EmailDeck), not a thread filter.
    if (folder === 'email')     return false;
    if (folder === 'unread')    return (t.unread?.any || 0) > 0;
    if (folder === 'pinned')    return !!t.pinned;
    if (folder === 'unmatched') return t.matchedKind === 'unknown';
    if (folder === 'clients')   return t.matchedKind === 'client';
    if (folder === 'leads')     return t.matchedKind === 'lead';
    if (folder === 'snoozed')   return t.snoozedUntil && t.snoozedUntil > Date.now();
    // EVERY thread with a staged reminder, not just the one you have open.
    // This folder used to be derived from the ACTIVE thread's messages, so a
    // reminder saved from an invoice drill vanished the moment the operator
    // opened another conversation — the folder was a view of one thread
    // wearing the name of the whole inbox. comms.scheduledThreadIds is the
    // collectionGroup listener over every thread's messages.
    if (folder === 'scheduled') return comms.scheduledThreadIds.has(t.id);
    return true;
  }

  // What the phone's folder button says it is showing.
  const activeFolderLabel = $derived(
    FOLDERS.find((f) => f.key === activeFolder)?.label || 'Inbox'
  );

  const counts = $derived.by(() => {
    // One pass over the threads instead of eleven filters — same predicates
    // as inFolder(), just tallied in a single loop per Firestore tick.
    const out = {};
    for (const f of FOLDERS) out[f.key] = 0;
    const now = Date.now();
    for (const t of comms.threads) {
      if (t.archived) { out.archived++; continue; }
      out.inbox++;
      if (threadInsight(t)) out.action++;
      if ((t.unread?.any || 0) > 0) out.unread++;
      if (t.pinned) out.pinned++;
      if (t.matchedKind === 'unknown') out.unmatched++;
      else if (t.matchedKind === 'client') out.clients++;
      else if (t.matchedKind === 'lead') out.leads++;
      if (t.snoozedUntil && t.snoozedUntil > now) out.snoozed++;
      if (comms.scheduledThreadIds.has(t.id)) out.scheduled++;
    }
    // Email badge = unread emails, not threads.
    out.email = comms.emails.filter(e => !e.read && !e.archived).length;
    return out;
  });

  /* ───────── A STAGED TEXT THAT HAS COME DUE ─────────
     A reminder is a note to a human, and a note nobody reads is not a
     reminder. When its time passes, the row it belongs to says so — in the
     inbox, at the top of the list, wherever the operator already is.

     THE COVENANT, restated where it would be easiest to break: this is a
     LABEL. Nothing here sends, schedules a send, or arms a timer that could.
     `radarClock` is the same 30-second tick the age chips ride, so a reminder
     crossing its hour lights the row without anything polling Firestore. */
  const dueTexts = $derived.by(() => {
    // Live time, re-read on every tick: the tick itself runs up to 30s
    // behind the row's own clock, so "waiting 4h" sat beside "5h".
    const now = Math.max(radarClock, Date.now());
    const out = {};
    for (const [id, row] of comms.scheduledByThread) {
      if (!row || !(row.nextAt > 0) || row.nextAt > now) continue;
      out[id] = row.preview || '';
    }
    return out;
  });

  // Presentational only — copy + icon for the thread-list empty state, tuned
  // per folder so an empty Inbox reads differently from an empty Snoozed/Archive.
  const EMPTY_COPY = {
    inbox:     { icon: 'inbox',     title: 'Inbox zero',           sub: 'No conversations yet. Start one with New, or texts will land here.' },
    action:    { icon: 'flag',      title: 'Nothing needs action', sub: 'Texts that ask for a date, a booking, a change or a price land here.' },
    unread:    { icon: 'check-circle', title: 'All caught up',     sub: "You've read everything. Nice." },
    pinned:    { icon: 'pin',       title: 'Nothing pinned',       sub: 'Pin a conversation (P) to keep it at the top.' },
    unmatched: { icon: 'phone',     title: 'No new numbers',       sub: 'Everyone who texts is already a client or a lead.' },
    clients:   { icon: 'client',    title: 'No client threads',    sub: 'Conversations matched to a client show up here.' },
    leads:     { icon: 'leads',     title: 'No lead threads',      sub: 'Conversations matched to a lead show up here.' },
    scheduled: { icon: 'clock',     title: 'Nothing staged',       sub: 'Stage a text from any conversation and it waits here as a "Reminder · you send it". Nothing on this account ever fires one on its own.' },
    snoozed:   { icon: 'snooze',    title: 'No snoozed threads',   sub: 'Snooze a conversation (S) to deal with it later.' },
    archived:  { icon: 'archive',   title: 'Archive is empty',     sub: 'Archived conversations are tucked away here.' }
  };
  const emptyCopy = $derived.by(() => {
    const base = EMPTY_COPY[activeFolder] || EMPTY_COPY.inbox;
    // Search-with-no-results gets its own, clearer message.
    if (q.trim()) return { icon: 'search', title: 'No matches', sub: `Nothing matches "${q.trim()}" in ${(FOLDERS.find(f => f.key === activeFolder)?.label || 'this folder')}.` };
    return base;
  });

  // ─────────────── Threads — filtered + sorted ───────────────
  const filtered = $derived.by(() => {
    let arr = comms.threads.filter(t => inFolder(t, activeFolder));
    const term = q.trim().toLowerCase();
    if (term) {
      arr = arr.filter(t =>
        (t.matchedName || '').toLowerCase().includes(term) ||
        phoneMatches(t.phone, term) ||
        (t.lastMsgPreview || '').toLowerCase().includes(term)
      );
    }
    arr = arr.slice();
    // 'priority' is deliberately absent from this chain: the ranked order
    // needs the intel map, which needs this list, so it is applied one derive
    // downstream in `listThreads`. Here the array simply stays as it came.
    if (sortMode === 'recent') {
      arr.sort((a, b) => {
        // Pinned first, then by lastMsgAt desc
        const ap = a.pinned ? 1 : 0, bp = b.pinned ? 1 : 0;
        if (ap !== bp) return bp - ap;
        const at = a.lastMsgAt?.toMillis?.() ?? 0;
        const bt = b.lastMsgAt?.toMillis?.() ?? 0;
        return bt - at;
      });
    } else if (sortMode === 'name') {
      arr.sort((a, b) => String(a.matchedName || a.phone || '').localeCompare(String(b.matchedName || b.phone || '')));
    } else if (sortMode === 'unread') {
      arr.sort((a, b) => (b.unread?.any || 0) - (a.unread?.any || 0));
    }
    return arr;
  });

  /* ───────── WHERE THE SEARCH HIT ─────────
     `filtered` above matches on three fields and then throws away which one
     it was, so eleven surviving rows all looked like ordinary rows and the
     only way to see why any of them was still on screen was to open it. This
     re-runs the same three predicates over the ALREADY-FILTERED list — every
     row in it matched, so this is a walk over the answer, not a second search
     — and records which field won, in the order the row can use:

       name    → the row already prints it; the row marks it in place.
       message → the preview, which the row DOES print but ellipsed at ~45
                 characters, and the hit is routinely past that. The row gets
                 a windowed copy centred on the match instead (ui.js
                 matchParts) and prints it at both densities.
       number  → the row prints the NAME, never the digits that matched, so
                 without this line a phone search looks like it matched
                 nothing at all.

     Precedence is that order and not "best" match: it is what the row can
     show without repeating itself. */
  const searchHits = $derived.by(() => {
    const out = {};
    const term = q.trim();
    if (!term) return out;
    const low = term.toLowerCase();
    for (const t of filtered) {
      if ((t.matchedName || '').toLowerCase().includes(low)) { out[t.id] = { where: 'name' }; continue; }
      const prev = t.lastMsgPreview || '';
      if (prev.toLowerCase().includes(low)) { out[t.id] = { where: 'message', text: prev }; continue; }
      if (phoneMatches(t.phone, term)) { out[t.id] = { where: 'number', text: formatPhone(t.phone) || t.phone }; continue; }
    }
    return out;
  });

  /* Search is FOLDER-SCOPED, which is right while it is finding things and
     wrong the moment it finds nothing: searching Leads for a name that turned
     into a client returns "No matches" while the operator's own inbox holds
     the thread. Counted only when the current folder came back empty — the
     whole-book walk is not worth running to answer a question nobody asked. */
  const searchAllCount = $derived.by(() => {
    const term = q.trim();
    if (!term || filtered.length > 0 || activeFolder === 'inbox') return 0;
    const low = term.toLowerCase();
    let n = 0;
    for (const t of comms.threads) {
      if (t.archived) continue;
      if ((t.matchedName || '').toLowerCase().includes(low) ||
          phoneMatches(t.phone, term) ||
          (t.lastMsgPreview || '').toLowerCase().includes(low)) n++;
    }
    return n;
  });

  // Changing folder or search REPLACES the list — the old scroll offset means
  // nothing against new contents, so start at the top. (Coming back from a
  // conversation is the opposite case and is handled by never unmounting the
  // list; its offset survives untouched.)
  $effect(() => {
    activeFolder; q; sortMode; waveFilter;
    const list = threadsCellEl?.querySelector('.tl-list');
    if (list && list.scrollTop) list.scrollTop = 0;
  });

  const activeThread = $derived(comms.threads.find(t => t.id === comms.activeThreadId) || null);

  // ─────────────── Context derivations ───────────────
  const ctxClient = $derived.by(() => {
    if (!activeThread || activeThread.matchedKind !== 'client') return null;
    return store.clients.find(c => c.id === activeThread.matchedId) || null;
  });
  const ctxLead = $derived.by(() => {
    if (!activeThread || activeThread.matchedKind !== 'lead') return null;
    return store.leads.find(l => l.id === activeThread.matchedId) || null;
  });
  const ctxAllJobs = $derived.by(() => {
    if (!ctxClient) return [];
    return store.jobs.filter(j => j.clientId === ctxClient.id)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  });
  const ctxAllInvoices = $derived.by(() => {
    if (!ctxClient) return [];
    return store.invoices.filter(i => i.clientId === ctxClient.id)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  });
  const ctxJobs = $derived.by(() => ctxAllJobs.slice(0, 6));
  const ctxInvoices = $derived.by(() => ctxAllInvoices.slice(0, 6));
  const ctxUnpaidInvoices = $derived.by(() => ctxAllInvoices.filter(i => !isInvoicePaid(i)));
  const ctxUnpaid  = $derived.by(() => ctxUnpaidInvoices.reduce((s, i) => s + invoiceDue(i), 0));
  const ctxLastJob = $derived.by(() => ctxAllJobs[0] || null);
  const ctxNextJob = $derived.by(() => {
    const today = todayISO();
    return ctxAllJobs.filter(j => (j.date || '') >= today).reverse()[0] || ctxLastJob;
  });

  // Smart reply chips — based on active client context
  const smartReplies = $derived.by(() => {
    if (!ctxClient) return [];
    const c = ctxClient;
    const out = [];
    // The operator's day — a UTC slice made 8pm in Ontario "tomorrow".
    const today = todayISO();
    const tomorrow = (() => {
      const d = new Date(); d.setDate(d.getDate() + 1);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    })();

    const upcoming = ctxAllJobs.find(j => j.date === tomorrow);
    if (upcoming) {
      out.push({
        key: 'confirm-tomorrow',
        label: 'Confirm tomorrow',
        // GSM-7 hyphen (an em dash bills the text at double), the app's time
        // style ("9am", not "09:00"), and the shared greeting rule.
        body: `Hi ${greetClient(c)}, quick reminder - we've got your ${(upcoming.service || 'service').toLowerCase()} scheduled tomorrow${upcoming.time ? ' at ' + fmtTime(upcoming.time) : ''}. Reply YES to confirm.`,
        tone: 'cobalt'
      });
    }

    const todayJob = ctxAllJobs.find(j => j.date === today);
    if (todayJob && isJobDone(todayJob)) {
      out.push({
        key: 'thanks',
        label: 'Thanks!',
        body: `Thanks ${greetClient(c) === 'there' ? '' : greetClient(c) + ' '}- all wrapped up at your place today. Anything we missed, just text back!`,
        tone: 'green'
      });
    } else if (todayJob && todayJob.status !== 'done' && todayJob.status !== 'completed') {
      out.push({
        key: 'omw',
        label: 'On the way',
        body: `Hi ${greetClient(c)}, heading out to your place now. See you soon!`,
        tone: 'cobalt'
      });
    }

    const unpaid = ctxUnpaidInvoices;
    if (unpaid.length > 0) {
      const total = unpaid.reduce((s, i) => s + invoiceDue(i), 0);
      out.push({
        key: 'pay-reminder',
        label: 'Payment reminder',
        body: `Hi ${greetClient(c)}, friendly reminder that your invoice${unpaid.length > 1 ? 's' : ''} for ${moneyExact(total)} is outstanding. Let me know if you have any questions. Thanks!`,
        tone: 'amber'
      });
    }

    return out;
  });

  // Context for template rendering
  const composeContext = $derived.by(() => {
    if (ctxClient) {
      const c = ctxClient;
      // Find a recent or upcoming job for context
      const next = ctxJobs.find(j => (j.date || '') >= todayISO()) || ctxJobs[0];
      // Filled the way a customer reads it: first name, the day in words
      // (it was "2026-10-09"), money to the cent.
      return {
        name: greetClient(c),
        date: next?.date ? relativeDay(next.date) : '',
        time: fmtTime(next?.time || ''),
        service: next?.service || c.service || '',
        total: next ? moneyExact(next.total) : (ctxInvoices[0] ? moneyExact(invoiceDue(ctxInvoices[0])) : '')
      };
    }
    if (ctxLead) {
      const l = ctxLead;
      return { name: l.name || '', service: l.service || '' };
    }
    return { name: '' };
  });

  /* ─────────────── The two books, indexed once ───────────────
     Money owed and the next job, per client, in one pass each. They move only
     when their own book moves, and every per-thread reader below shares them.

     This replaced a genuinely expensive shape: `quietLane` ran a full
     `store.invoices.reduce` INSIDE its per-thread loop, so a 600-thread inbox
     against a 400-invoice book did a quarter of a million iterations on every
     radar tick — for a number this map now has ready. */
  const owedByClient = $derived.by(() => {
    const m = new Map();
    for (const i of store.invoices) {
      if (!i || isInvoicePaid(i)) continue;
      const due = invoiceDue(i);
      if (!(due > 0)) continue;
      m.set(i.clientId, (m.get(i.clientId) || 0) + due);
    }
    return m;
  });

  // The NEXT job per client — today or later, cancelled excluded. `ctxNextJob`
  // computes the same thing for the one open thread; this is the whole book.
  const nextJobByClient = $derived.by(() => {
    const today = todayISO();
    const m = new Map();
    for (const j of store.jobs) {
      const d = j?.date || '';
      if (!d || d < today) continue;
      if (String(j.status || '').toLowerCase() === 'cancelled') continue;
      const prev = m.get(j.clientId);
      if (!prev || d < prev.date) m.set(j.clientId, j);
    }
    return m;
  });

  /* PAID INVOICES, per client, in the same one pass — for the same reason.
     `recentPaymentFor` (format.js owns the 21-day window and the pick) is a
     search of the WHOLE invoice book, so calling it once per thread is exactly
     the shape the note above exists to kill. The rule stays in format.js; this
     hands it that one client's invoices instead of everybody's. */
  const paidByClient = $derived.by(() => {
    const m = new Map();
    for (const i of store.invoices) {
      if (!i || !isInvoicePaid(i)) continue;
      const list = m.get(i.clientId);
      if (list) list.push(i); else m.set(i.clientId, [i]);
    }
    return m;
  });

  /* THE STOPPED CARDS, indexed once, for the third book-walk on the row.
     `reachOf` looks for another card carrying the same NUMBER that has opted
     out, and the first thing it asks of every record it is handed is
     `smsOptOut`. Handing it only the records that already answered yes is the
     identical search — same function, same order, same verdict — over a
     handful of rows instead of both books, per thread, on every radar tick. */
  const stoppedClients = $derived.by(() => store.clients.filter(c => c?.smsOptOut));
  const stoppedLeads   = $derived.by(() => store.leads.filter(l => l?.smsOptOut));

  // ─────────────── Reply radar ───────────────
  // Two pinned lanes above the inbox. "Needs reply": inbound-last threads
  // waiting on us, oldest first, age-toned (leads go red at 5 minutes —
  // speed-to-lead). "Went quiet": outbound-last threads silent 3+ days with
  // money still on the table (unpaid invoice or a live quote).
  let radarClock = $state(Date.now());
  let radarTimer = null;

  const RADAR_AMBER_MS    = 60 * 60 * 1000;           // 1h — reply going stale
  const RADAR_RED_MS      = 4 * 60 * 60 * 1000;       // 4h — reply overdue
  const RADAR_LEAD_RED_MS = 5 * 60 * 1000;            // 5m — a lead cooling off
  const RADAR_QUIET_MS    = 3 * 24 * 60 * 60 * 1000;  // 3d — thread went quiet

  function replyTone(t, ageMs) {
    if (t.matchedKind === 'lead') return ageMs >= RADAR_LEAD_RED_MS ? 'red' : 'green';
    if (ageMs >= RADAR_RED_MS)   return 'red';
    if (ageMs >= RADAR_AMBER_MS) return 'amber';
    return 'green';
  }

  const needsReplyLane = $derived.by(() => {
    // Live time, re-read on every tick: the tick itself runs up to 30s
    // behind the row's own clock, so "waiting 4h" sat beside "5h".
    const now = Math.max(radarClock, Date.now());
    const out = [];
    for (const t of comms.threads) {
      if (t.archived || t.resolved) continue;
      if (t.lastMsgDirection !== 'in') continue;
      if (t.snoozedUntil && t.snoozedUntil > now) continue;
      const ms = t.lastMsgAt?.toMillis?.() ?? 0;
      if (!ms) continue;
      out.push({ t, tone: replyTone(t, now - ms), age: ts(t.lastMsgAt), ms });
    }
    out.sort((a, b) => a.ms - b.ms); // oldest first — longest-waiting on top
    return out;
  });

  // Age chips for the thread list — id → { age, tone }. Prop-driven so
  // ThreadList stays presentation-pure.
  const replyAges = $derived.by(() => {
    const m = {};
    for (const r of needsReplyLane) m[r.t.id] = { age: r.age, tone: r.tone };
    return m;
  });

  const quietLane = $derived.by(() => {
    // Live time, re-read on every tick: the tick itself runs up to 30s
    // behind the row's own clock, so "waiting 4h" sat beside "5h".
    const now = Math.max(radarClock, Date.now());
    const out = [];
    for (const t of comms.threads) {
      if (t.archived) continue;
      if (t.lastMsgDirection !== 'out') continue;
      // Snooze means "not now" everywhere in Comms — honor it here too.
      if (t.snoozedUntil && t.snoozedUntil > now) continue;
      if (!t.matchedId) continue;
      const ms = t.lastMsgAt?.toMillis?.() ?? 0;
      if (!ms || now - ms < RADAR_QUIET_MS) continue;
      // Money on the table? Unpaid invoices first (clients), then a live quote.
      let fact = null;
      if (t.matchedKind === 'client') {
        // One map lookup, not a scan of the whole invoice book per thread.
        const due = owedByClient.get(t.matchedId) || 0;
        if (due > 0) fact = 'invoice ' + money(due);
      }
      if (!fact) {
        const qt = store.quotes.find(x =>
          (x.status === 'sent' || x.status === 'viewed') &&
          (t.matchedKind === 'client' ? x.clientId === t.matchedId : x.leadId === t.matchedId));
        if (qt) {
          const amt = quoteValue(qt);   // format.js precedence, not a hand-rolled || chain
          fact = amt > 0 ? 'quote ' + money(amt) : 'quote out';
        }
      }
      if (!fact) continue;
      out.push({ t, fact: `${fact} · quiet ${(q => q === 1 ? '1 day' : q + ' days')(Math.floor((now - ms) / 86400000))}`, ms });
    }
    out.sort((a, b) => a.ms - b.ms); // quietest first
    return out;
  });

  function openFromRadar(id) { openThread(id); }

  // The assistant's deck: everyone the ranking says is waiting on you, best
  // first. Same intel the list sorts by — the deck never disagrees with it.
  const triageItems = $derived.by(() => {
    const now = Date.now();
    return comms.threads
      .filter(t => !t.archived && t.lastMsgDirection === 'in' && !(t.snoozedUntil && t.snoozedUntil > now))
      .map(t => ({ t, intel: inboxIntel[t.id] || null }))
      .filter(x => x.intel)
      .sort((a, b) => (b.intel.score || 0) - (a.intel.score || 0))
      .slice(0, 6);
  });

  /* ═══════════════════════════════════════════════════════════════════════
     THE INBOX'S ANSWER — who needs me, in what order, and why

     Every triage decision needs a fact the row did not carry: does this
     person owe money, do they have a job on Thursday, did they opt out, did
     the last thing we sent them even arrive, and was this reply caused by a
     blast. All five are already in the app; none of them reached the list.

     Shape: three cheap index maps that only move when their own book moves,
     then ONE pass over the threads per tick that turns them into a signal
     bag, a score, and the words for that score. The scoring itself lives in
     lib/comms/ui.js so a node suite can drive the shipped code.
     ═══════════════════════════════════════════════════════════════════════ */

  const clientById = $derived.by(() => new Map(store.clients.map(c => [c.id, c])));
  const leadById   = $derived.by(() => new Map(store.leads.map(l => [l.id, l])));

  // Campaign membership by phone. Deliberately reads Date.now() rather than
  // radarClock: the only thing `now` does here is set a 21-day cutoff, and
  // re-walking forty rosters every 30 seconds to move a three-week line by
  // half a minute is work nobody asked for. This recomputes when the campaign
  // records or either book changes, which is exactly when it can differ.
  const campaignWave = $derived.by(() => campaignMembership(store.campaigns, {
    now: Date.now(),
    resolve: (ref) => (ref.kind === 'lead' ? leadById.get(ref.id)?.phone : clientById.get(ref.id)?.phone)
  }));

  // "job Tomorrow" reads wrong mid-phrase and "job THURSDAY" is a shout —
  // relativeDay's own words, lowercased only where they are not a weekday.
  function jobWord(dateStr) {
    const r = relativeDay(dateStr);
    return (r === 'Today' || r === 'Tomorrow' || r === 'Yesterday') ? r.toLowerCase() : r;
  }
  function daysUntil(dateStr) {
    if (!dateStr) return null;
    const d = new Date(String(dateStr) + 'T12:00:00');
    if (isNaN(d.getTime())) return null;
    const t = new Date(todayISO() + 'T12:00:00');
    return Math.round((d - t) / 86_400_000);
  }

  /**
   * ONE pass, every fact the inbox needs, keyed by thread id.
   * `intel[id]` = { sig, rank, reasons, state, campaign, canBook, confirmJob,
   *                 recordKind, recordId, optedOut, unreachable }
   */
  // Campaign id → the keywords its message asked people to reply with.
  // Rebuilt only when the campaign list changes, never per-thread.
  const askedByCampaign = $derived.by(() => {
    const m = new Map();
    if (typeof campaignsApi.askedKeywords !== 'function') return m;
    for (const c of store.campaigns || []) {
      if (!c?.id || !c?.body) continue;
      const k = campaignsApi.askedKeywords(c.body);
      if (k.length) m.set(c.id, k);
    }
    return m;
  });
  const askedFor = (id) => askedByCampaign.get(id) || null;

  // A job booked for this client after their newest text arrived means the
  // text has been acted on: the row stops offering Book off the same words.
  const jobsCreatedByClient = $derived.by(() => {
    const m = new Map();
    for (const j of store.jobs || []) {
      if (j.status === 'cancelled') continue;
      const at = Date.parse(j.createdAt || j._createdAt || '');
      if (!Number.isFinite(at)) continue;
      if (at > (m.get(j.clientId) || 0)) m.set(j.clientId, at);
    }
    return m;
  });
  function bookedSince(t) {
    const sent = t.lastMsgAt?.toMillis?.() ?? 0;
    return !!(sent && (jobsCreatedByClient.get(t.matchedId) || 0) >= sent);
  }

  const inboxIntel = $derived.by(() => {
    // Live time, re-read on every tick: the tick itself runs up to 30s
    // behind the row's own clock, so "waiting 4h" sat beside "5h".
    const now = Math.max(radarClock, Date.now());
    const owed = owedByClient, jobs = nextJobByClient;
    const byPhone = campaignWave.byPhone;
    const out = {};
    for (const t of comms.threads) {
      const isClient = t.matchedKind === 'client';
      const rec = isClient ? clientById.get(t.matchedId) : (t.matchedKind === 'lead' ? leadById.get(t.matchedId) : null);
      const job = isClient ? jobs.get(t.matchedId) : null;
      const jobInDays = job ? daysUntil(job.date) : null;
      const insight = threadInsight(t);
      const member = byPhone.get(phoneKey(t.phone)) || null;
      // CAN WE TEXT THIS PERSON — one rule, lib/consent.js, the same one the
      // composer, the chase queue and the drills ask. It reads the thread
      // stamp, the card stamp AND a STOP recorded on this number under a
      // different card, which is the case an inline `smsOptOut` test on the
      // matched record has always missed.
      const reach = reachOf({
        record: rec, kind: t.matchedKind, phone: t.phone, thread: t,
        clients: stoppedClients, leads: stoppedLeads
      });
      // MONEY THAT ALREADY LANDED. Only ever when nothing is owed — a client
      // who paid one invoice and owes another is an "owes" row, and two money
      // phrases on one line is the row telling you nothing. format.js owns
      // the window (21 days) and the search; this just asks.
      const rp = isClient ? recentPaymentFor(t.matchedId, paidByClient.get(t.matchedId) || [], isInvoicePaid) : null;
      // outcomeMeta is campaigns.svelte.js's — the delivery ladder has one
      // reader in this app and this is it. `lost` is failed-or-undelivered;
      // `reached` is a confirmed handset.
      const om = member ? outcomeMeta(member.outcome) : null;
      const facts = {
        owed: isClient ? (owed.get(t.matchedId) || 0) : 0,
        owedLabel: '',
        jobInDays,
        jobLabel: job ? jobWord(job.date) : '',
        // Booked since the text came in: the ask is answered, so the row
        // stops saying "wants a booking" and the job chip takes over.
        insightKind: (insight?.kind === 'book' && bookedSince(t)) ? null : (insight?.kind || null),
        urgent: !!insight?.urgent,
        bookable: !!insight?.cand && !bookedSince(t),
        paidClaim: insight?.kind === 'payment' && t.lastMsgDirection === 'in' && claimsPaid(t.lastMsgPreview),
        // OPT-OUT, READ AT LAST — and read by the shared leaf, so the row and
        // the composer can never disagree about whether a number is blocked.
        optedOut: reach.blocked,
        unreachable: !!reach.dead,
        paidLabel: '',
        campaign: member,
        campaignLost: !!om?.lost,
        campaignReached: !!om?.reached,
        // What the blast this person is replying to actually asked for.
        // threadSignals uses it to tell a counted poll answer ("SNOW") from a
        // person talking ("do you supply the lights?") so the second kind
        // sorts above the first. Memoised per campaign — askedKeywords runs a
        // regex over the body, and the inbox rebuilds this map on a clock.
        campaignAsked: member ? askedFor(member.id) : null
      };
      if (facts.owed > 0) facts.owedLabel = money(facts.owed);
      else if (rp) facts.paidLabel = 'Paid ' + moneyExact(invoiceDue(rp.inv));
      const sig = threadSignals(t, facts, now);
      const rank = rankThread(sig);
      out[t.id] = {
        sig, rank, facts,
        score: rank.score,
        reasons: rank.reasons.slice(0, 3),
        state: threadState(sig),
        // Lifted out of `facts` because the row needs them in COMPACT density
        // too, where there is no why-line to carry the words — and these three
        // are the ones that change what the operator is allowed to do next.
        optedOut: facts.optedOut,
        unreachable: facts.unreachable,
        undelivered: facts.campaignLost,
        campaignId: member?.id || null,
        campaignName: member?.name || '',
        // ── THE HEADER'S FACTS ──
        // The conversation header knew the phone number, the opt-out and the
        // campaign, and nothing about the two things the operator is actually
        // texting this person about: money and the next visit. All four were
        // already computed here for the ROW, and the pane was the one surface
        // in the deck that never received them. Flat on the entry (not inside
        // `facts`) because this is the shape the pane's `intel` prop takes.
        owed: facts.owed,
        owedLabel: facts.owedLabel,
        jobLabel: facts.jobLabel,
        jobInDays,
        nextJob: job,
        paidLabel: facts.paidLabel,
        // The invoice the payment was ON, so the header's mark can open it
        // rather than being a dead phrase. Null whenever there is no paid
        // label, which keeps the two fields from ever disagreeing.
        paidInvoiceId: facts.paidLabel ? (rp?.inv?.id ?? null) : null,
        campaign: member,
        // The two verbs the row can offer without opening the thread. Both
        // still need a human press — the covenant is not negotiable.
        canBook: !!(isClient && insight?.cand && !bookedSince(t)),
        bookCand: (isClient && insight?.cand && !bookedSince(t)) ? insight.cand : null,
        confirmJob: (job && jobInDays !== null && jobInDays <= 2 &&
                     !['confirmed', 'done', 'completed'].includes(String(job.status || '').toLowerCase()))
                    ? job : null,
        recordKind: t.matchedKind || 'unknown',
        recordId: t.matchedId || null,
        recordName: rec?.name || ''
      };
    }
    return out;
  });

  /* ───────── THE CAMPAIGN WAVE ─────────
     After 229 recipients the inbox fills with replies to ONE message. Worked
     one row at a time that is a mess; worked as a wave it is an afternoon.
     The strip below the radar names the newest blast that is actually
     producing inbox traffic, counts what it did, reaches the campaign record
     in one tap — and filters the list to it in another, so the ordinary
     traffic underneath stays exactly where it was rather than being buried. */
  let waveFilter = $state(null);

  // Every campaign that has put traffic in this inbox, and what it did.
  const waveTally = $derived.by(() => {
    const tally = new Map();
    for (const t of comms.threads) {
      if (t.archived) continue;
      const it = inboxIntel[t.id];
      const m = it?.facts?.campaign;
      if (!m) continue;
      let row = tally.get(m.id);
      if (!row) {
        row = { id: m.id, name: m.name, sentAt: m.sentAt, threads: 0, replied: 0, unread: 0, lost: 0, optedOut: 0 };
        tally.set(m.id, row);
      }
      row.threads++;
      if (it.sig.campaignReply) row.replied++;
      if (it.state.unread) row.unread++;
      if (it.facts.campaignLost) row.lost++;
      if (it.facts.optedOut) row.optedOut++;
    }
    return tally;
  });

  // The one on the strip: whatever the operator is working, else the newest
  // blast with real traffic. ONE wave at a time — two strips is two things to
  // read before the list, and the list is the point.
  const waveSummary = $derived.by(() => {
    if (waveFilter && waveTally.has(waveFilter)) return waveTally.get(waveFilter);
    let best = null;
    for (const row of waveTally.values()) {
      if (row.threads < 2) continue;
      if (!best || row.sentAt > best.sentAt) best = row;
    }
    return best;
  });

  const waveAgeDays = $derived(waveSummary ? Math.floor((Date.now() - waveSummary.sentAt) / 86_400_000) : 0);

  /* ───────── A BLAST GOING OUT RIGHT NOW ─────────
     229 sends take minutes, and until this the only two windows in the app
     that knew one was in flight were the composer modal doing the sending and
     the campaign record. Everywhere else — including the inbox the replies are
     about to land in — showed nothing. Worse for a crew: the second person to
     open the composer got a refusal sentence as their first news that anybody
     was sending at all.

     The send LEASE is already the app's one answer to "is a run in flight"
     (campaigns.svelte.js). This is a reader of it and nothing more: no
     acquire, no refresh, no clear, no send. `held` is a live run; a `stale`
     lease inside the last hour is a run that stopped without finishing, which
     is a different and more urgent sentence.

     The 30-second tick exists for ONE reason: a lease expires on a clock, so
     without it a finished run would sit on this strip until something else
     happened to re-render the route. */
  let leaseTick = $state(Date.now());
  $effect(() => {
    const h = setInterval(() => { leaseTick = Date.now(); }, 30_000);
    return () => clearInterval(h);
  });
  const STALE_RUN_MS = 3_600_000;
  const sending = $derived.by(() => {
    leaseTick;
    const l = readSendLease();
    if (l.status === 'held') return l;
    if (l.stale && l.since && Date.now() - l.since < STALE_RUN_MS) return l;
    return null;
  });
  // The record's own name when the account has it, empty when it does not —
  // kept apart from the sentence's fallback so the button's label can say
  // "Open the campaign record" instead of "Open the a campaign record".
  const sendingTitled = $derived.by(() =>
    (store.campaigns || []).find(c => c.id === sending?.campaignId)?.name || ''
  );
  const sendingName = $derived(sendingTitled || 'a campaign');
  const sendingAge = $derived.by(() => {
    leaseTick;
    return sending?.since ? shortAge(Date.now() - sending.since) : '';
  });

  function toggleWave() {
    if (!waveSummary) return;
    waveFilter = waveFilter === waveSummary.id ? null : waveSummary.id;
    selectedIds = new Set();
  }
  // A filter that outlives the thing it filters is a list that looks broken.
  $effect(() => {
    if (waveFilter && !waveTally.has(waveFilter)) waveFilter = null;
  });

  // ?cmp=<campaignId> — the campaign carried ACROSS the deep link. Today
  // `#/comms?t=<threadId>` arrives from CampaignDrill, ChaseQueue and
  // ThreadIntel carrying the thread and nothing else, so an operator who
  // clicked "text them" from a blast lands in an inbox that has forgotten why
  // they are there. Reading it now costs nothing and is inert until a sender
  // appends it (CampaignDrill's `textRow` is the first, and belongs to the
  // campaigns wave — see docs/COMMS-CONNECTIVITY.md §6.4).
  let pendingWave = $state(null);
  $effect(() => {
    if (!pendingWave) return;
    if (waveTally.has(pendingWave)) { waveFilter = pendingWave; pendingWave = null; }
  });

  /* ───────── The list the deck actually renders ─────────
     `filtered` is folder + search. This applies the wave filter and, in
     priority mode, the ranked order. The three chronological sorts are left
     exactly as they were — an operator who asks for "recent first" gets
     recent first, with the facts still on every row. */
  const listThreads = $derived.by(() => {
    let arr = filtered;
    if (waveFilter) arr = arr.filter(t => inboxIntel[t.id]?.campaignId === waveFilter);
    if (sortMode !== 'priority') return arr;
    const rows = [];
    for (const t of arr) {
      const it = inboxIntel[t.id];
      if (it) rows.push({ t, sig: it.sig, rank: it.rank });
    }
    return holdOrder(orderThreads(rows).map(r => r.t), arr);
  });

  /* ───────── ROWS DON'T MOVE UNDER YOUR THUMB ─────────
     The ranked order re-scored on every change, including the ones you
     make: open a thread (it is read now), and it slid down a slot while
     you were looking at it; mark one, and the row you were aiming at next
     was somewhere else. Mail clients settled this long ago — the list holds
     still while you work it, and re-sorts when something NEW arrives or
     you come back to it. So the ranked order is held, and re-taken only
     when a text comes in, the view changes (folder, search, order, wave),
     or the list is shown again after a conversation. A row that leaves the
     view (archived, resolved) simply goes; nothing else shifts. */
  let heldIds = null;
  let heldKey = '';
  let inboundSeen = 0;
  function holdOrder(ranked, pool) {
    let inbound = 0;
    for (const t of pool) {
      if (t.lastMsgDirection !== 'in') continue;
      const ms = t.lastMsgAt?.toMillis?.() ?? 0;
      if (ms > inbound) inbound = ms;
    }
    const key = activeFolder + '|' + q.trim() + '|' + sortMode + '|' + (waveFilter || '') + '|' + listEpoch;
    if (!heldIds || key !== heldKey || inbound > inboundSeen) {
      heldIds = ranked.map((t) => t.id);
      heldKey = key;
      inboundSeen = Math.max(inboundSeen, inbound);
      return ranked;
    }
    const at = new Map(heldIds.map((id, i) => [id, i]));
    // Anything not in the held order (rare: it arrived without a new inbound
    // stamp) keeps its ranked place after the held rows.
    return ranked.slice().sort((a, b) => (at.has(a.id) ? at.get(a.id) : 1e6) - (at.has(b.id) ? at.get(b.id) : 1e6));
  }
  // Bumped when the list is shown again (back from a conversation on a phone).
  let listEpoch = $state(0);

  // ───────── Row triage — the five verbs, without opening the thread ─────────
  // Every one of these is a control a human presses. Nothing here sends,
  // nothing here books on its own: `rowBook` opens the same scheduling sheet
  // the conversation uses, pre-filled with the customer's own words.

  // MARK READ. markThreadRead() is the app's ONE path that zeroes a thread's
  // unread counters (every numeric key, not just `.any`, or per-owner counts
  // drift positive across reads). No second implementation, no new Firestore
  // surface.
  //
  // It used to go through selectThread, which zeroed the counters as a SIDE
  // EFFECT of changing the selection — so on the wide deck, marking row 40
  // read yanked the conversation the operator was reading out of the pane and
  // replaced it with row 40. Marking read is not opening. This does exactly
  // what it says and nothing else, on both layouts.
  function rowMarkRead(t) {
    if (!t || !(t.unread?.any > 0)) return;
    markThreadRead(t.id);
    toast.info('Marked read');
  }

  let qsOpen = $state(false);
  let qsClientId = $state(null);
  let qsDate = $state('');
  let qsTime = $state('');
  let qsSubtitle = $state('');
  function rowBook(t) {
    const it = inboxIntel[t?.id];
    if (!it?.canBook || !it.bookCand) return;
    qsClientId = it.recordId;
    qsDate = it.bookCand.dateISO || '';
    qsTime = it.bookCand.time || '';
    qsSubtitle = 'From their text: “' + String(t.lastMsgPreview || '').slice(0, 80) + '” — adjust anything before saving.';
    qsOpen = true;
  }

  // CONFIRM — the same one-field write the conversation's suggestion bar
  // makes (ConversationPane:745 confirmUpcoming). Nothing is sent.
  async function rowConfirm(t) {
    const job = inboxIntel[t?.id]?.confirmJob;
    if (!job) return;
    try {
      await patchData((raw) => ({
        jobs: (raw.jobs || []).map(j => j.id === job.id ? { ...j, status: 'confirmed' } : j)
      }));
      toast.success('Job confirmed · ' + jobWord(job.date));
    } catch (e) { toast.error(actionFailed('confirm that job', e)); }
  }

  // OPEN THE RECORD. `matchedKind` + `matchedId` have been sitting on the row
  // since the beginning, used only to tint an avatar.
  function rowOpenRecord(t) {
    const it = inboxIntel[t?.id];
    if (!it?.recordId) { toast.info('No client or lead on this number yet'); return; }
    if (it.recordKind === 'lead') openLead(it.recordId);
    else openClient(it.recordId);
  }

  // ─────────────── Conversation canvas position ───────────────
  // stickToBottom (lib/comms/ui.js) owns the scroll physics of the message
  // stream; it reports back so we can offer the reader a way down instead of
  // dragging them there. `unseen` only ever climbs while they're up in the
  // history — the moment they're near the bottom it zeroes itself.
  let convoPinned = $state(true);
  let convoUnseen = $state(0);
  // { jump(), holdHistory() } — registered by the action. holdHistory is
  // handed to the pane so that loading older messages keeps the reader's
  // anchor and doesn't read as a burst of arrivals.
  let convoJump = null;
  const showJump = $derived(!convoPinned && convoUnseen > 0 && !!comms.activeThreadId);
  function onConvoState(s) {
    convoPinned = s.pinned;
    convoUnseen = s.unseen;
  }

  /* ───────── READ STATE — a text you are looking at is a text you have read ──
     The server increments `unread.any` on every inbound, and until this the
     ONLY thing that ever zeroed it was changing the selection: selectThread
     early-returns on an unchanged id, so a message landing in the thread
     already on screen stayed unread on the row, in the folder count and on the
     Unread vital — on this device and on every other one — until the operator
     clicked away and back.

     The four conditions are the honest definition of "read", and none of them
     is optional:
       · the tab is actually VISIBLE (a thread left open on a background tab
         overnight is not read);
       · on a phone the CONVERSATION pane is the one on screen, not the list;
       · the canvas is PINNED to the bottom — a reader up in the history has
         not seen the new arrival, which is exactly what the jump chip is for;
       · there is something to zero, so this never writes for the sake of it.

     Called from the effect below (selection, arrivals, pane, scroll position)
     and from the visibilitychange listener in onMount, because coming back to
     the tab is the one transition no reactive dependency here can see. */
  function markOpenThreadRead() {
    const t = activeThread;
    if (!t || !(t.unread?.any > 0)) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (isPhone && mobilePane !== 'convo') return;
    if (!convoPinned) return;
    markThreadRead(t.id);
  }
  $effect(() => {
    // Named reads, so the dependency list is the sentence above and not an
    // accident of what the function happened to touch first.
    activeThread; comms.activeMessages.length; mobilePane; isPhone; convoPinned;
    markOpenThreadRead();
  });

  // ─────────────── Band metrics ───────────────
  // The band sits over whichever lane is open, so it has to count THAT lane.
  // On the email folder the deck below is EmailDeck — reporting SMS unread /
  // awaiting-reply / scheduled over it was the header describing a surface
  // that wasn't on screen.
  const needsReplyCount = $derived(comms.threads.filter(t => !t.archived && isUnresponded(t)).length);
  const emailInbox = $derived(comms.emails.filter(e => !e.archived).length);
  // The Fall blast's 18 undelivered + 18 failed were found by reading a
  // report, days later. A text that never arrived is a fact about TODAY, and
  // it belongs on the header of the screen the operator already has open.
  // Only ever shown when it is non-zero — a permanent "0 not delivered" is
  // chrome, and this vital is supposed to be an alarm.
  const undeliveredCount = $derived.by(() => {
    let n = 0;
    for (const t of comms.threads) {
      if (t.archived) continue;
      if (inboxIntel[t.id]?.facts?.campaignLost) n++;
    }
    return n;
  });
  const headerMetrics = $derived(
    activeFolder === 'email'
      ? [
          {
            label: 'Unread',
            value: String(counts.email || 0),
            tone: (counts.email || 0) > 0 ? 'cobalt' : 'neutral'
          },
          {
            label: 'In inbox',
            value: String(emailInbox),
            tone: 'neutral'
          }
        ]
      : [
          {
            label: 'Unread',
            value: String(counts.unread || 0),
            tone: (counts.unread || 0) > 0 ? 'cobalt' : 'neutral'
          },
          {
            label: 'Awaiting reply',
            value: String(needsReplyCount),
            tone: needsReplyCount > 0 ? 'negative' : 'neutral'
          },
          {
            label: 'Scheduled',
            value: String(counts.scheduled || 0),
            tone: 'neutral'
          },
          ...(undeliveredCount > 0
            ? [{ label: 'Not delivered', value: String(undeliveredCount), tone: 'negative' }]
            : [])
        ]
  );

  // ─────────────── Context slide-over (below 1280px) ───────────────
  // The ContextRail cell disappears from the deck grid on tablet/phone —
  // this sheet keeps client stats, mark-paid and onboarding reachable via
  // the info button in the conversation header.
  let railOpen = $state(false);

  // ─────────────── New message (to any phone) ───────────────
  let newMsgOpen = $state(false);
  // ONE "To", like every phone: type a name or a number. It was two fields —
  // a number box (type a name there and nothing happened) and a separate
  // "Match to client / lead (optional)" search — so texting a customer you
  // know meant typing them twice. A pick becomes a recipient chip.
  let newMsgTo = $state('');         // what's typed: a name or a number
  let newMsgPick = $state(null);     // { kind: 'client'|'lead', id, name, phone, sub }
  let newMsgBody = $state('');
  let newMsgBusy = $state(false);
  let nmModalEl = $state(null);
  let nmToEl = $state(null);
  let nmLastFocused = null;
  const newMsgClientId = $derived(newMsgPick?.kind === 'client' ? newMsgPick.id : null);

  function openNewMessage(preTo = '') {
    newMsgTo = preTo;
    newMsgPick = null;
    newMsgBody = '';
    newMsgOpen = true;
  }

  // New-message modal: lock background scroll, focus the first field on open,
  // restore focus on close (parity with Modal.svelte). Esc + Tab-trap are
  // handled in onKey below.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (newMsgOpen) {
      nmLastFocused = document.activeElement;
      document.documentElement.style.overflow = 'hidden';
      queueMicrotask(() => {
        if (nmModalEl) {
          const first = nmModalEl.querySelector('input:not([disabled]), textarea:not([disabled])');
          (first || nmModalEl).focus?.();
        }
      });
    } else {
      document.documentElement.style.overflow = '';
      if (nmLastFocused?.focus) { try { nmLastFocused.focus(); } catch (_) {} }
    }
    return () => { document.documentElement.style.overflow = ''; };
  });

  // Who the "To" could be: clients and open leads, by name, street or the
  // digits typed so far. Letters search names; digits search numbers.
  const newMsgMatches = $derived.by(() => {
    if (newMsgPick) return [];
    const raw = newMsgTo.trim();
    const digits = raw.replace(/\D/g, '');
    const term = /[a-z]/i.test(raw) ? raw.toLowerCase() : '';
    if (!term && digits.length < 3) return [];
    const hit = (name, phone, address) => term
      ? ((name || '').toLowerCase().includes(term) || (address || '').toLowerCase().includes(term))
      : String(phone || '').replace(/\D/g, '').includes(digits);
    const out = [];
    for (const c of store.clients) {
      if (c && hit(c.name, c.phone, c.address)) out.push({ kind: 'client', id: c.id, name: c.name || 'Unnamed', phone: c.phone || '', sub: c.address || '' });
    }
    for (const l of store.leads) {
      if (l && !l._convertedTo && l.status !== 'lost' && hit(l.name, l.phone, l.address)) out.push({ kind: 'lead', id: l.id, name: l.name || 'Unnamed', phone: l.phone || '', sub: l.service || '' });
    }
    return out.slice(0, 6);
  });

  function pickNewMsg(r) {
    newMsgPick = r;
    newMsgTo = r.phone ? formatPhone(r.phone) : '';
    queueMicrotask(() => nmModalEl?.querySelector('textarea')?.focus());
  }
  function clearNewMsgPick() {
    newMsgPick = null;
    newMsgTo = '';
    queueMicrotask(() => nmToEl?.focus());
  }

  /* THE COLD-TEXT PATH, and the two things it used to get wrong.

     (1) CONSENT. This was the one send surface in the app with no opt-out
     check at all: a number that had replied STOP took the message, Twilio
     refused it with 21610, and the operator read the carrier's code. The
     refusal is now the SAME rule the conversation composer uses — consentOf
     over the thread doc and the matched card, consentSentence for the words —
     rather than a fourth inline `smsOptOut` test that could drift from it.

     (2) THE 400ms GUESS. The old code sent, promised "thread opening...", and
     set a timer, betting the threads snapshot would carry the new doc by the
     time it fired. When it did not, the pane rendered its empty state OVER a
     message that had already gone out. `ensureThreadForPhone` creates the doc
     first, so by the time the send resolves the id is real and the open is
     synchronous. */
  const newMsgRecord = $derived.by(() => {
    if (newMsgPick?.kind === 'client') return store.clients.find(c => c.id === newMsgPick.id) || null;
    if (newMsgPick?.kind === 'lead') return store.leads.find(l => l.id === newMsgPick.id) || null;
    const key = phoneKey(newMsgTo);
    if (!key) return null;
    return store.clients.find(c => phoneKey(c.phone) === key)
        || store.leads.find(l => phoneKey(l.phone) === key)
        || null;
  });
  const newMsgConsent = $derived.by(() => {
    const key = phoneKey(newMsgTo);
    if (!key && !newMsgRecord) return null;
    const id = threadIdForPhone(normalizePhone(newMsgTo));
    const thread = id ? (comms.threads.find(t => t.id === id) || null) : null;
    return consentOf(thread, newMsgRecord);
  });

  // The one sentence that turns a dead Send button back into a form. Every
  // half of `disabled` gets named, in the order a person fills the form, so
  // the hint changes as they work rather than restating the whole rule. The
  // consent refusal is last because it is the only one that is not the
  // operator's to fix by typing.
  const newMsgDigits = $derived(newMsgTo.replace(/\D/g, ''));
  const newMsgWhy = $derived(
    newMsgPick && !newMsgPick.phone ? `${newMsgPick.name} has no number on file.`
    : !newMsgTo.trim()   ? 'Type a name or a number.'
    : /[a-z]/i.test(newMsgTo) && !newMsgPick ? (newMsgMatches.length ? 'Pick who it\'s to from the list.' : 'Nobody by that name — type their number.')
    : newMsgDigits.length < 10 ? 'That number looks short.'
    : !newMsgBody.trim() ? 'Write the message first.'
    : newMsgConsent?.blocked ? consentSentence(newMsgConsent)
    : ''
  );
  const newMsgBlocked = $derived(!!newMsgConsent?.blocked);

  async function sendNewMessage() {
    const digits = newMsgTo.replace(/\D/g, '');
    if (digits.length < 10) {
      toast.error('Enter a valid phone number');
      return;
    }
    if (!newMsgBody.trim()) {
      toast.error('Write a message');
      return;
    }
    if (newMsgConsent?.blocked) {
      toast.error(consentSentence(newMsgConsent));
      return;
    }
    newMsgBusy = true;
    try {
      // The thread doc FIRST — the send needs somewhere to land, and the open
      // below needs an id that already exists. Its OWN catch, because a
      // Firestore write that was refused is not a send that failed: it has a
      // different verb, and its raw text must never reach a toast either.
      let id = null;
      try {
        // IN THE SANDBOX, NEVER. ensureThreadForPhone is a real getDoc plus a
        // real setDoc against the live project and it carries no DEMO branch
        // of its own — every other write in the app returns before doing that.
        // The id it would hand back is derivable here anyway: the thread id IS
        // the normalised number, which is exactly what sendSMS computes for
        // the same phone one line below. The optimistic row is then the whole
        // thread the sandbox needs.
        id = DEMO
          ? threadIdForPhone(normalizePhone(newMsgTo))
          : await ensureThreadForPhone(newMsgTo);
      } catch (e) {
        toast.error(actionFailed('open that conversation', e));
        return;
      }
      if (id && !comms.threads.some(t => t.id === id)) {
        // Optimistic row so the list is not empty behind the conversation for
        // however long the snapshot takes. The snapshot replaces it wholesale.
        comms.threads = [
          { id, phone: normalizePhone(newMsgTo), matchedKind: 'unknown', unread: {} },
          ...comms.threads
        ];
      }
      const sentResult = await sendSMS({
        toPhone: newMsgTo,
        body: newMsgBody,
        clientId: newMsgClientId,
        leadId: newMsgPick?.kind === 'lead' ? newMsgPick.id : null,
        sender: 'v2-new-message',
        handoff: true
      });
      if (sentResult?.handedOff) toast.info(handoffSentence(sentResult, newMsgTo));
      else toast.success('Sent');
      newMsgOpen = false;
      // openThread — NOT selectThread: selecting only sets activeThreadId,
      // which on a phone leaves the reader staring at the list. The route's
      // ONE path also flips the pane and pushes the synthetic history entry,
      // so Android back pops to the list instead of leaving Comms.
      if (id) openThread(id);
    } catch (e) {
      // M-SEND: sendSMS already carries the one human sentence for the
      // failure. Never the raw carrier text, never a code.
      toast.error(e.message);
    } finally {
      newMsgBusy = false;
    }
  }

  // ─────────────── Actions ───────────────
  // Every one of these is a Firestore write. Firestore applies it to the
  // local cache first, so the row flips instantly — but if the write never
  // lands (offline, rules) the cache silently rolls back and the user is
  // left thinking they pinned/archived something they didn't. Catch and say
  // so out loud; without the catch the rejection was also unhandled.
  async function actThread(fn, okMsg, failMsg) {
    try { await fn(); toast.info(okMsg); }
    catch (e) { toast.error(failMsg + ': ' + (e?.message || e)); }
  }
  const actPin     = (t) => actThread(() => pinThread(t.id, !t.pinned), t.pinned ? 'Unpinned' : 'Pinned', 'Pin failed');
  const actSnooze  = (t) => actThread(() => snoozeThread(t.id, Date.now() + 24*3600*1000), 'Snoozed 24h', 'Snooze failed');
  const actResolve = (t) => actThread(() => markResolved(t.id, !t.resolved), t.resolved ? 'Reopened' : 'Resolved', 'Failed');
  const actArchive = (t) => actThread(() => archiveThread(t.id, !t.archived), t.archived ? 'Unarchived' : 'Archived', 'Archive failed');

  // Bulk actions
  function clearSelection() { selectedIds = new Set(); }

  async function bulk(action) {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    // Independent doc writes — fire them in parallel instead of serially
    // blocking for one Firestore round-trip per selected thread.
    // allSettled, not all: these are N independent writes, so one rejection
    // must not report the whole batch as failed (Promise.all reported "Bulk
    // failed" and left the selection intact even when 19 of 20 landed).
    const results = await Promise.allSettled(ids.map(id => {
      if (action === 'pin')      return pinThread(id, true);
      if (action === 'archive')  return archiveThread(id, true);
      if (action === 'snooze')   return snoozeThread(id, Date.now() + 24*3600*1000);
      if (action === 'resolve')  return markResolved(id, true);
      return Promise.resolve();
    }));
    const failed = results.filter(r => r.status === 'rejected');
    const ok = results.length - failed.length;
    if (failed.length) console.error('[comms] bulk ' + action + ' failures', failed.map(f => f.reason));
    if (failed.length && ok)  toast.warn(`${ok} · ${action} · ${failed.length} failed`);
    else if (failed.length)   toast.error(`Bulk ${action} failed — nothing was saved`);
    else                      toast.success(`${ids.length} thread${ids.length === 1 ? '' : 's'} · ${action}`);
    // Commit tick — the same one the row swipe and a successful send fire,
    // from the one grammar rather than a fourth copy of the number 10.
    if (ok) haptic(HAPTIC.commit);
    if (ok) clearSelection();
  }

  // ─────────────── Keyboard shortcuts ───────────────
  function onKey(e) {
    // New-message modal owns the keyboard while open: Esc closes, Tab traps
    // focus, and thread shortcuts (j/k/etc) are suppressed underneath it.
    if (newMsgOpen) {
      if (e.key === 'Escape') { e.preventDefault(); newMsgOpen = false; return; }
      if (e.key === 'Tab' && nmModalEl) {
        const focusables = nmModalEl.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }
    // Skip if typing in an input/textarea/contenteditable
    const t = e.target;
    if (t && (t.matches?.('input, textarea') || t.isContentEditable)) {
      if (e.key === 'Escape') {
        convoPane?.blurComposerIf(t);
        return;
      }
      /* THE HALF OF `/` THAT WAS MISSING. Focusing the search field was the
         whole shortcut: once the term was typed the hands had to leave the
         keyboard, find the mouse and click a row, so the accelerator paid for
         itself for exactly one keystroke. ArrowDown (and Enter) hand focus to
         the first row, where the list's own j/k/Enter take over; ArrowUp off
         row 0 comes back (ThreadList's onFocusSearch).

         Enter FOCUSES rather than opens, deliberately. On a phone that key is
         the keyboard's "Search" button and it is pressed to dismiss the
         keyboard as often as to commit — navigating out of the list on it
         would open a conversation nobody asked for. One more press of Enter,
         on the row, opens it. */
      if (t === searchEl && (e.key === 'ArrowDown' || e.key === 'Enter') && listThreads.length) {
        e.preventDefault();
        threadListApi?.focusFirst();
      }
      return;
    }
    const arr = listThreads;
    const cur = arr.findIndex(x => x.id === comms.activeThreadId);
    if (e.key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = arr[Math.min(arr.length - 1, cur + 1)] || arr[0];
      if (next) selectThread(next.id);
    } else if (e.key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = arr[Math.max(0, cur - 1)] || arr[arr.length - 1];
      if (prev) selectThread(prev.id);
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      // On a phone the composer lives in the pane that may currently be
      // pushed off-screen (and inert) — bring it forward before focusing it.
      openConvo();
      convoPane?.focusComposer('sms');
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      openConvo();
      convoPane?.focusComposer('note');
    } else if (e.key === 'e' || e.key === 'E') {
      e.preventDefault();
      if (activeThread) actArchive(activeThread);
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      if (activeThread) actSnooze(activeThread);
    } else if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      if (activeThread) actPin(activeThread);
    } else if (e.key === '/') {
      e.preventDefault();
      searchEl?.focus();
    } else if (e.key === 'Escape') {
      if (railOpen) { railOpen = false; return; }
      // Phone: Escape is "back" — same pop as the header arrow and the
      // edge-swipe, so all three routes through one function.
      if (isPhone && mobilePane === 'convo') { backToThreads(); return; }
      clearSelection();
    }
  }
</script>

<!-- data-pane drives the phone chrome (the command band steps aside while a
     conversation is open); use:keyboardInset publishes the on-screen
     keyboard's height as --comms-kb so the composer is never buried. -->
<!-- No texting number and nothing here yet: say what texting does today
     instead of an inbox that can never fill. -->
{#if !inAppTexting() && comms.threads.length === 0 && !(comms.emails?.length > 0)}
<NoNumber onnew={() => (newMsgOpen = true)} />
{:else}
<div class="comms" data-pane={mobilePane} data-band={bandLifted ? 'lifted' : 'rest'} use:keyboardInset>

  <!-- ───────── Command band ─────────
       Unboxed hero band on the shared deck scaffold (command-band + cb-stack)
       — matches Jobs/Invoices/Quotes/Crew/Clients/Leads. Headline comms
       numbers, then search + folder pills + New message, then smart blasts. -->
  <section class="command-band comms-band" class:searching={phoneSearch} bind:this={bandEl}>
    <!-- Row 1: identity + live vitals as compact chips + primary actions.
         One tight row — the conversation is the star, not the header.
         .cmd-fold exists only on the phone band, where this row rides the
         list's scroll away; it is the grid container the fold interpolates
         (see .cmd-fold in the stylesheet). Inert on desktop. -->
    <div class="cmd-fold">
    <div class="cmd-top">
      <div class="cmd-id v2-id">
        <p class="v2-eyebrow"><Icon name="comms" size={14} />Comms · Inbox</p>
        <h1 class="cmd-title v2-title">
          {#if counts.unread}{counts.unread} waiting on you.{:else}All caught up.{/if}
          <span class="v2-m">{comms.threads.length} conversations</span>
        </h1>
        <div class="cmd-vitals">
          {#each headerMetrics as m (m.label)}
            <span class="vital" data-tone={m.tone}>
              {#if m.tone !== 'neutral'}<span class="vital-dot" aria-hidden="true"></span>{/if}
              <span class="vital-n">{m.value}</span>
              <span class="vital-l">{m.label}</span>
            </span>
          {/each}
        </div>
      </div>

      <div class="cmd-actions">
        <label class="search" aria-label="Search threads">
          <Icon name="search" size={15} />
          <input
            type="search"
            bind:this={searchEl}
            bind:value={q}
            placeholder="Search…  (/)"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            enterkeyhint="search"
          />
        </label>
        <!-- Mass-SMS is deliberately NOT a phone-thumb surface (the opt-out
             rails covenant): the wrapper is display:contents everywhere it
             shows — so desktop layout is untouched to the pixel — and
             display:none on small phones. Campaigns stays on desktop. -->
        <span class="cmd-camp">
          <Button variant="secondary" size="md" onclick={() => window.dispatchEvent(new CustomEvent('bulksms:open', { detail: {} }))}>
            {#snippet icon()}<Icon name="send" size={14} />{/snippet}
            {#snippet children()}Campaigns{/snippet}
          </Button>
        </span>
        <Button variant="primary" size="md" onclick={() => openNewMessage()}>
          {#snippet icon()}<Icon name="edit" size={14} />{/snippet}
          {#snippet children()}New{/snippet}
        </Button>
      </div>
    </div>
    <div class="tri-desk"><TriageDeck items={triageItems} total={comms.threads.length} onOpen={(id) => openThread(id)} /></div>
    </div><!-- /.cmd-fold -->

    <!-- Row 2: folder switcher — quiet editorial text-tabs on a hairline
         baseline, cobalt underline marks the active one. No pill track, no
         filled chips: the type carries the state. -->
    <div class="cmd-bar">
      <!-- ═══ THE PHONE GETS A PICKER, NOT A RAIL ═══════════════════════════
           Eleven folders is 834px of tabs behind a 343px window, so six of
           them are always off-screen and which six depends on where the rail
           happens to be scrolled. Momentum-scrolling the active one back into
           view makes it usable; it does not make it FINDABLE, and "hard to
           find shit" is exactly what the owner said about this screen.
           Scrolling is the honest answer to a rail that cannot fit. The
           better answer is not to have a rail.
           So the phone gets one button naming where you are, and a sheet that
           shows all eleven at once with their counts — the pattern every
           phone mail client settles on. The rail is unchanged from 721px up,
           where it does fit and direct switching is faster than a sheet. -->
      <button
        class="folder-pick"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={folderSheet}
        onclick={() => (folderSheet = true)}
      >
        <span class="folder-pick-l">{activeFolderLabel}</span>
        {#if counts[activeFolder]}<span class="folder-pick-n">{counts[activeFolder]}</span>{/if}
        {#if sortMode !== 'priority'}<span class="folder-pick-sort">· {(SORTS.find((s) => s.key === sortMode) || SORTS[0]).short}</span>{/if}
        <Icon name="chevron-down" size={13} />
      </button>

      <!-- The phone's search and compose, on the SAME row as the folder.
           They had a band of their own — a full-width field and a filled
           button — which on a 375px screen is 44px permanently spent on two
           controls used a few times a day, directly above a list that is the
           reason the screen exists. Here they are icons on a row that had
           room, and search opens the same field, focused. Inert on desktop,
           where the band has width to spare and the field stays open. -->
      <span class="cmd-bar-acts">
        <button
          class="bar-icon bar-search"
          class:open={phoneSearch}
          type="button"
          aria-label="Search messages"
          aria-expanded={phoneSearch}
          onclick={() => { phoneSearch = !phoneSearch; if (phoneSearch) queueMicrotask(() => searchEl?.focus()); else q = ''; }}
        >
          <Icon name={phoneSearch ? 'close' : 'search'} size={15} />
          {#if !phoneSearch}<span class="bar-search-l">Search</span>{/if}
        </button>
        <button class="bar-icon bar-icon-go" type="button" aria-label="New message" onclick={() => openNewMessage()}>
          <Icon name="edit" size={16} />
        </button>
      </span>

      <div
        class="folder-tabs"
        role="group"
        aria-label="Folder"
        use:keepActiveInView={{ key: activeFolder + '|' + mobilePane }}
      >
        {#each FOLDERS.filter((f) => PRIMARY_FOLDERS.includes(f.key)) as f (f.key)}
          <button
            class="ftab"
            class:on={activeFolder === f.key}
            data-on={activeFolder === f.key}
            aria-pressed={activeFolder === f.key}
            onclick={() => setFolder(f.key)}
            type="button"
          >
            <span class="ftab-l">{f.label}</span>
            {#if counts[f.key]}
              <span class="ftab-n" class:warn={f.key === 'unread'}>{counts[f.key]}</span>
            {/if}
          </button>
        {/each}
        <label class="ftab ftab-more" class:on={!PRIMARY_FOLDERS.includes(activeFolder)}>
          <span class="sr-only">More folders</span>
          <select
            value={PRIMARY_FOLDERS.includes(activeFolder) ? '' : activeFolder}
            onchange={(e) => { if (e.currentTarget.value) setFolder(e.currentTarget.value); }}
          >
            <option value="" disabled>More</option>
            {#each FOLDERS.filter((f) => !PRIMARY_FOLDERS.includes(f.key)) as f (f.key)}
              <option value={f.key}>{f.label}{counts[f.key] ? ' · ' + counts[f.key] : ''}</option>
            {/each}
          </select>
          <Icon name="chevron-down" size={14} />
        </label>
      </div>

    </div>
  </section>

  <!-- Every folder at once, with its count, one tap to switch. Phone only —
       the rail above is still the desktop control. -->
  <Modal bind:open={folderSheet} title="Messages" size="sm">
    {#snippet children()}
      <p class="fsheet-h">Show</p>
      <ul class="fsheet">
        {#each FOLDERS as f (f.key)}
          <li>
            <button
              class="fsheet-row"
              class:on={activeFolder === f.key}
              type="button"
              aria-current={activeFolder === f.key ? 'true' : undefined}
              onclick={() => { setFolder(f.key); folderSheet = false; }}
            >
              <Icon name={f.icon} size={15} />
              <span class="fsheet-l">{f.label}</span>
              {#if counts[f.key]}
                <span class="fsheet-n" class:warn={f.key === 'unread'}>{counts[f.key]}</span>
              {/if}
              {#if activeFolder === f.key}<Icon name="check" size={14} />{/if}
            </button>
          </li>
        {/each}
      </ul>
      <!-- Order and selection: the list's own tool row on a desk, here on a
           phone, one tap from the button that names where you are. -->
      <p class="fsheet-h">Order</p>
      <ul class="fsheet">
        {#each SORTS as s (s.key)}
          <li>
            <button class="fsheet-row" class:on={sortMode === s.key} type="button"
              aria-current={sortMode === s.key ? 'true' : undefined}
              onclick={() => { sortMode = s.key; folderSheet = false; }}>
              <Icon name={s.icon} size={15} />
              <span class="fsheet-l">{s.label}</span>
              {#if sortMode === s.key}<Icon name="check" size={14} />{/if}
            </button>
          </li>
        {/each}
      </ul>
      <ul class="fsheet fsheet-last">
        <li>
          <button class="fsheet-row" type="button" onclick={() => { folderSheet = false; threadListApi?.startSelecting?.(); }}>
            <Icon name="check-circle" size={15} />
            <span class="fsheet-l">Select conversations</span>
          </button>
        </li>
      </ul>
    {/snippet}
  </Modal>

  {#if activeFolder === 'email'}
    <!-- ───────── Email deck ─────────
         The email lane of the hub — list + reader, same intelligence. -->
    <EmailDeck />
  {:else}
  <!-- ───────── The deck ─────────
       Three Atlas panels: inbox · conversation · context. Each pane manages
       its own internal scroll; the deck grid owns the remaining viewport. -->
  <!-- Edge-drag from the left pops back to the list, the way every phone
       messaging app works — the header arrow is a long reach on a big screen.
       Strictly gated (left edge only, horizontal lock, never under a dialog)
       so it can't eat a scroll. -->
  <div
    class="deck"
    data-mobile-pane={mobilePane}
    use:swipeBack={{
      enabled: isPhone && mobilePane === 'convo',
      pane: mobilePane,
      onBack: () => backToThreads()
    }}
  >
    <div
      class="cell cell-threads"
      bind:this={threadsCellEl}
      inert={(isPhone && mobilePane === 'convo') || undefined}
    >
      <div class="tri-phone"><TriageDeck items={triageItems} total={comms.threads.length} onOpen={(id) => openThread(id)} /></div>
      <!-- ───────── Reply radar ─────────
           Pinned lanes above the inbox: who's waiting on us (oldest first,
           age-toned) and who went quiet with money on the table. Quiet
           editorial sections on desktop; compact chip rails on phones. -->
      <!-- In "who needs you" order the list below IS the needs-reply lane,
           ranked — five of the same names printed twice, one above the
           other. The lane stays for the chronological orders, where it is
           the only place the waiting are pulled together. -->
      {#if (needsReplyLane.length > 0 && sortMode !== 'priority') || quietLane.length > 0}
        <section class="radar" aria-label="Reply radar">
          {#if needsReplyLane.length > 0 && sortMode !== 'priority'}
            <div class="lane">
              <header class="lane-head">
                <h2 class="lane-title">Needs reply</h2>
                <span class="lane-count">{needsReplyLane.length}</span>
              </header>
              <ul class="lane-rows">
                {#each needsReplyLane.slice(0, 5) as r (r.t.id)}
                  <li>
                    <button class="lane-row" type="button" onclick={() => openFromRadar(r.t.id)}>
                      <span class="lane-name">{r.t.matchedName || formatPhone(r.t.phone) || 'Unknown'}</span>
                      <span class="lane-preview">{r.t.lastMsgPreview || ''}</span>
                      <span class="age" data-tone={r.tone} title="Waiting {r.age} for a reply">{r.age}</span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if needsReplyLane.length > 5}
                <p class="lane-more">+{needsReplyLane.length - 5} more waiting in the list</p>
              {/if}
            </div>
          {/if}
          {#if quietLane.length > 0}
            <div class="lane">
              <header class="lane-head">
                <h2 class="lane-title">Went quiet</h2>
                <span class="lane-count">{quietLane.length}</span>
              </header>
              <ul class="lane-rows">
                {#each quietLane.slice(0, 4) as r (r.t.id)}
                  <li>
                    <button class="lane-row" type="button" onclick={() => openFromRadar(r.t.id)}>
                      <span class="lane-name">{r.t.matchedName || formatPhone(r.t.phone) || 'Unknown'}</span>
                      <span class="lane-fact">{r.fact}</span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if quietLane.length > 4}
                <p class="lane-more">+{quietLane.length - 4} more gone quiet</p>
              {/if}
            </div>
          {/if}
        </section>
      {/if}
      <!-- ───────── A run in flight ─────────
           One hairline strip, the same grammar as the wave below it: a cobalt
           dot, a sentence, and one way into the record. It is only ever on
           screen while there is a run to describe, so it is never chrome.
           Nothing here sends or stops anything — the lease is read, never
           written. -->
      {#if sending}
        <section class="wave run" aria-label={sending.status === 'held' ? 'Campaign run in progress' : 'Campaign run that stopped'}>
          <p class="run-line">
            <span class="wave-dot" aria-hidden="true"></span>
            {#if sending.status === 'held'}
              <span class="run-txt"><span class="run-who">{sending.holder}</span> is sending {sendingName}{#if sendingAge}{' · '}started {sendingAge} ago{/if}</span>
            {:else}
              <span class="run-txt">A run from <span class="run-who">{sending.holder}</span> stopped{#if sendingAge} {sendingAge} ago{/if}</span>
            {/if}
          </p>
          {#if sending.campaignId}
            <button
              class="wave-open run-open"
              type="button"
              onclick={() => openCampaign(sending.campaignId)}
              aria-label={sendingTitled ? 'Open the ' + sendingTitled + ' campaign record' : 'Open the campaign record'}
              title="Open the campaign record"
            >
              <span class="run-verb">Open</span>
            </button>
          {/if}
        </section>
      {/if}
      <!-- ───────── The campaign wave ─────────
           229 recipients, and for the next two days the inbox is mostly one
           message coming back. This strip is the wave, named: how many of
           these threads it put there, how many answered, how many never got
           it, how many said stop. Tapping it works the wave ALONE; tapping
           again hands the inbox back with everything in it. The arrow reaches
           the campaign record itself — the first edge in the app that points
           from a conversation back at the blast that caused it. -->
      {#if waveSummary}
        <section class="wave" class:on={waveFilter === waveSummary.id} aria-label="Campaign wave">
          <button
            class="wave-main"
            type="button"
            onclick={toggleWave}
            aria-pressed={waveFilter === waveSummary.id}
            title={waveFilter === waveSummary.id ? 'Show every conversation again' : 'Show only replies to this campaign'}
          >
            <span class="wave-dot" aria-hidden="true"></span>
            <span class="wave-name">{waveSummary.name}</span>
            <span class="wave-facts">
              <span class="num">{waveSummary.threads}</span> here{#if waveAgeDays > 0}, sent <span class="num">{waveAgeDays === 1 ? '1 day' : waveAgeDays + ' days'}</span> ago{:else}, sent today{/if}{#if waveSummary.replied}{' · '}<span class="num">{waveSummary.replied}</span> replied{/if}{#if waveSummary.lost}{' · '}<span class="num bad">{waveSummary.lost}</span> never arrived{/if}{#if waveSummary.optedOut}{' · '}<span class="num bad">{waveSummary.optedOut}</span> opted out{/if}
            </span>
            <span class="wave-act">{waveFilter === waveSummary.id ? 'Show everything' : 'Work the wave'}</span>
          </button>
          <button
            class="wave-open"
            type="button"
            onclick={() => openCampaign(waveSummary.id)}
            aria-label="Open the {waveSummary.name} campaign record"
            title="Open the campaign record"
          >
            <Icon name="external" size={13} />
          </button>
        </section>
      {/if}

      <!-- `loading` gates the empty state: skeleton rows while the threads
           subscription is still in flight, because "Inbox zero" over a cold
           boot on field LTE is a lie. `onListScroll` drives the band lift.

           The per-thread handlers are the row swipe's verbs, and they are
           handed over ONLY on the phone render. They TOGGLE (unpin, unarchive)
           and own their own toast + failure copy; without them ThreadList
           degrades to borrowing the bulk rail, which can only ever apply a
           state — a swipe-to-unpin would silently re-pin. Null above 900px so
           the desktop accelerator rail keeps the exact behaviour, copy and
           inert states it has today. -->

      <ThreadList
        bind:this={threadListApi}
        threads={listThreads}
        activeId={comms.activeThreadId}
        folderLabel={FOLDERS.find(f => f.key === activeFolder)?.label || ''}
        emptyCopy={emptyCopy}
        loading={comms.threadsLoadState === 'loading'}
        onListScroll={onListScroll}
        searchActive={!!q.trim()}
        showNewCta={activeFolder === 'inbox' || activeFolder === 'clients' || activeFolder === 'leads'}
        {replyAges}
        {drafts}
        {dueTexts}
        intel={inboxIntel}
        searchTerm={q.trim()}
        {searchHits}
        {searchAllCount}
        onSearchAll={() => setFolder('inbox')}
        onFocusSearch={() => searchEl?.focus()}
        waveId={waveFilter}
        listKey={activeFolder + '|' + q.trim() + '|' + sortMode + '|' + (waveFilter || '')}
        bind:density
        bind:sortMode
        bind:selectedIds
        onSelect={openThread}
        onNewMessage={() => openNewMessage()}
        onBulk={bulk}
        onClearSelection={clearSelection}
        onClearSearch={() => q = ''}
        onPin={isPhone ? actPin : null}
        onSnooze={isPhone ? actSnooze : null}
        onResolve={isPhone ? actResolve : null}
        onArchive={isPhone ? actArchive : null}
        onMarkRead={rowMarkRead}
        onBook={rowBook}
        onConfirm={rowConfirm}
        onOpenRecord={rowOpenRecord}
      />
    </div>

    <!-- The conversation canvas. stickToBottom opens it at the newest message
         and follows arrivals only while you're already at the bottom; when
         you're up in the history it counts them instead and we offer the
         jump chip below.

         `intel` is THE HEADER'S FACTS. The inbox has always known what this
         person owes and when they are next booked — it computes both for the
         ROW — and the pane, the surface the operator is actually typing to
         them from, was the one cell in the deck that never received them. One
         entry from the same map the list reads: no second walk of the invoice
         book, no chance of the row and the header disagreeing. -->
    <div
      class="cell cell-convo"
      bind:this={convoCellEl}
      inert={(isPhone && mobilePane === 'threads') || undefined}
      use:stickToBottom={{
        key: comms.activeThreadId,
        onState: onConvoState,
        register: (api) => convoJump = api
      }}
    >
      <ConversationPane
        bind:this={convoPane}
        {activeThread}
        {smartReplies}
        {composeContext}
        intel={inboxIntel[comms.activeThreadId] || null}
        onBack={() => backToThreads()}
        onExpandHistory={() => convoJump?.holdHistory()}
        onInfo={() => railOpen = true}
        onNewMessage={() => openNewMessage()}
        onOpenTemplates={() => templatesEditorOpen = true}
        onPin={actPin}
        onSnooze={actSnooze}
        onResolve={actResolve}
        onArchive={actArchive}
      />
      <!-- Reading history when a text lands: the canvas holds still and this
           is the way back down. Floats on --convo-foot, the live height of
           the composer, so it never collides with the send row. -->
      {#if showJump}
        <button class="jump" type="button" onclick={() => convoJump?.jump()}>
          <span class="jump-dot" aria-hidden="true"></span>
          <span class="jump-l">{convoUnseen} new message{convoUnseen === 1 ? '' : 's'}</span>
          <Icon name="chevron-down" size={13} />
        </button>
      {/if}
    </div>

    <div class="cell cell-context">
      <ContextRail
        {activeThread}
        {ctxClient}
        {ctxLead}
        {ctxAllJobs}
        {ctxJobs}
        {ctxUnpaidInvoices}
        {ctxUnpaid}
        {ctxNextJob}
        onPrefillCompose={(text) => convoPane?.prefillCompose(text)}
      />
    </div>
  </div>

  <!-- Context slide-over — the rail as a right sheet below 1280px, opened
       from the conversation header's info button. Hidden on wide screens. -->
  {#if railOpen}
    <div class="rail-scrim" onclick={() => railOpen = false} role="presentation"></div>
    <aside class="rail-sheet" aria-label="Conversation details">
      <button class="rail-close" type="button" aria-label="Close details" onclick={() => railOpen = false}>
        <Icon name="close" size={14} />
      </button>
      <ContextRail
        {activeThread}
        {ctxClient}
        {ctxLead}
        {ctxAllJobs}
        {ctxJobs}
        {ctxUnpaidInvoices}
        {ctxUnpaid}
        {ctxNextJob}
        onPrefillCompose={(text) => { railOpen = false; convoPane?.prefillCompose(text); }}
      />
    </aside>
  {/if}
  {/if}

</div>
{/if}

<TemplatesEditor bind:open={templatesEditorOpen} />

<!-- Book from a ROW, without opening the thread — the same sheet the
     conversation uses, seeded with the date the customer's own text named.
     THE COVENANT: this opens a form. Nothing is booked and nothing is sent
     until a human presses Save in it. -->
<QuickScheduleModal
  bind:open={qsOpen}
  clientId={qsClientId}
  suggestedTotal={Number(store.clients.find(c => c.id === qsClientId)?.total) || 0}
  suggestedService={store.clients.find(c => c.id === qsClientId)?.service || ''}
  suggestedDate={qsDate}
  suggestedTime={qsTime}
  title="Book from the inbox"
  subtitle={qsSubtitle}
/>

<!-- New message — send to any phone number -->
{#if newMsgOpen}
  <div class="nm-overlay" onclick={(e) => { if (e.target === e.currentTarget) newMsgOpen = false; }} role="presentation">
    <div bind:this={nmModalEl} class="nm-modal" role="dialog" aria-modal="true" aria-label="New message" tabindex="-1">
      <header class="nm-head">
        <div>
          <h3>New message</h3>
        </div>
        <button class="nm-close" type="button" onclick={() => newMsgOpen = false} aria-label="Close"><Icon name="close" size={14} /></button>
      </header>

      <div class="nm-body">
        <!-- To: one field, a name or a number. A pick is a chip; ✕ to change. -->
        <div class="nm-to" class:picked={!!newMsgPick}>
          <span class="nm-to-l">To</span>
          {#if newMsgPick}
            <span class="nm-chip">
              <span class="nm-chip-ava" style="background:{colorFor(newMsgPick.name)}" aria-hidden="true">{initials(newMsgPick.name)}</span>
              <span class="nm-chip-name">{newMsgPick.name}</span>
              <span class="nm-chip-sub num">{newMsgPick.phone ? formatPhone(newMsgPick.phone) : 'no number'}</span>
              <button class="nm-chip-x" type="button" onclick={clearNewMsgPick} aria-label="Change who it's to"><Icon name="close" size={11} /></button>
            </span>
          {:else}
            <input
              bind:this={nmToEl}
              type="text"
              bind:value={newMsgTo}
              placeholder="Name or number"
              aria-label="To — a name or a number"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              enterkeyhint="next"
              use:autofocus
              onkeydown={(e) => { if (e.key === 'Enter' && newMsgMatches.length) { e.preventDefault(); if (newMsgMatches[0].phone) pickNewMsg(newMsgMatches[0]); } }}
            />
          {/if}
        </div>
        {#if newMsgMatches.length > 0}
          <ul class="nm-results">
            {#each newMsgMatches as r (r.kind + r.id)}
              <li>
                <button class="nm-result" type="button" disabled={!r.phone} onclick={() => pickNewMsg(r)}>
                  <span class="nm-result-ava" style="background:{colorFor(r.name)}" aria-hidden="true">{initials(r.name)}</span>
                  <span class="nm-result-text">
                    <span class="nm-result-name">{r.name}</span>
                    <span class="nm-result-sub">{r.kind === 'lead' ? 'Lead' : 'Client'}{r.sub ? ' · ' + r.sub : ''}</span>
                  </span>
                  <span class="nm-result-phone num">{r.phone ? formatPhone(r.phone) : 'no number'}</span>
                </button>
              </li>
            {/each}
          </ul>
        {:else if !newMsgPick && newMsgRecord && newMsgDigits.length >= 10}
          <!-- A number typed by hand that is already somebody's. -->
          <p class="nm-known">That's {newMsgRecord.name || 'a ' + (store.clients.includes(newMsgRecord) ? 'client' : 'lead')} — the text goes on their thread.</p>
        {/if}

        <label class="nm-field">
          <span>Message</span>
          <textarea
            bind:value={newMsgBody}
            placeholder={`Hi! This is ${ownerFirstName()} at ${businessName()}…`}
            rows="4"
          ></textarea>
        </label>

        <div class="nm-quick">
          {#each getTemplates().slice(0, 4) as t (t.key)}
            <button class="nm-quick-pill" type="button" onclick={() => newMsgBody = renderTemplate(t.body, { name: greetClient(newMsgRecord) })}>{t.label}</button>
          {/each}
        </div>
      </div>

      <footer class="nm-foot">
        <!-- WHY THE DEAD SEND EXPLAINS ITSELF NOW. This button greys out on
             two conditions and used to state neither — no title, no
             aria-label, no adjacent text — and neither field is marked
             required, so the honest read of the screen was "Send is broken".
             The hint sits in the footer rather than on the button because it
             has to be readable on a phone, where there is no hover to
             surface a title; the title carries the same words for a mouse. -->
        {#if newMsgWhy}<span class="nm-why">{newMsgWhy}</span>{/if}
        <Button variant="ghost" size="md" onclick={() => newMsgOpen = false}>{#snippet children()}Cancel{/snippet}</Button>
        <Button
          variant="primary"
          size="md"
          loading={newMsgBusy}
          disabled={newMsgDigits.length < 10 || !newMsgBody.trim() || (/[a-z]/i.test(newMsgTo) && !newMsgPick) || newMsgBlocked}
          title={newMsgWhy || 'Send this text'}
          onclick={sendNewMessage}
        >
          {#snippet icon()}<Icon name="send" size={14} />{/snippet}
          {#snippet children()}Send{/snippet}
        </Button>
      </footer>
    </div>
  </div>
{/if}

<style>
  /* ═══════════════════════════════════════════════════════════════════════
     Comms — Atlas deck. Full-bleed route: an unboxed command band up top,
     then a three-panel workspace (inbox · conversation · context) that owns
     the remaining viewport. Restrained color: cobalt brand, gold money,
     green/red semantic only.
     ═══════════════════════════════════════════════════════════════════════ */
  .comms {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-0);
    /* Short viewports: .main.bleed clips overflow, so the page scrolls HERE.
       Normal viewports: the deck's flex:1 fills exactly and no scroll shows. */
    overflow-y: auto;
    /* The on-screen keyboard covers the composer on iOS, which never shrinks
       the layout viewport for it. --comms-kb is the covered height, measured
       off visualViewport by the keyboardInset action; shortening the route by
       exactly that much parks the composer right on top of the keys. Base
       rule, NOT phone-only: an iPad in landscape (>900px, two-pane deck)
       raises the same keyboard, and rotating across the 900px boundary with
       it up must not strand the composer under the keys. Zero everywhere a
       keyboard isn't. */
    margin-bottom: var(--comms-kb, 0px);
  }
  @media (prefers-reduced-motion: no-preference) {
    .comms { transition: margin-bottom 160ms var(--ease-out); }
  }

  /* ───────── Command band ─────────
     The shared .command-band scaffold expects the padded .bento canvas; on
     this full-bleed route the band carries its own gutters. */
  .comms-band {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;      /* override base .command-band flex-end */
    justify-content: flex-start;
    padding: var(--s-3) var(--s-6) var(--s-3);
    gap: var(--s-3);
    border-bottom: 1px solid var(--panel-line);
  }
  /* Row 1 — identity + vitals on the left, actions on the right. */
  .cmd-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-4);
    flex-wrap: wrap;
  }
  .cmd-id { display: flex; align-items: baseline; gap: var(--s-5); min-width: 0; flex-wrap: wrap; }
  .cmd-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
  }
  /* Live vitals — ink-first numbers, tone carried by a dot. Secondary to
     the conversation: the room is the star, not the header. */
  .cmd-vitals { display: inline-flex; align-items: baseline; gap: var(--s-4); flex-wrap: wrap; }
  /* Dot + number + label is one atomic unit — never split across lines; the
     cluster wraps BETWEEN vitals instead. */
  .vital { display: inline-flex; align-items: baseline; gap: 6px; white-space: nowrap; }
  .vital-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
    align-self: center;
    flex: none;
  }
  .vital[data-tone="cobalt"] .vital-dot   { background: var(--cwc-cobalt); }
  .vital[data-tone="negative"] .vital-dot { background: var(--red); }
  .vital-n {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .vital-l {
    font-size: var(--t-label); font-weight: 500; letter-spacing: 0;
    color: var(--ink-3);
  }

  .cmd-actions { display: inline-flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
  /* Campaigns wrapper — transparent to layout (display:contents), so the
     button remains the flex item it has always been. It exists only so the
     small-phone block can take the control out entirely. */
  .cmd-camp { display: contents; }

  /* Row 2 — the folder rail. One child, full width: the tabs own the row and
     the hairline baseline runs edge to edge under them. */
  .cmd-bar {
    display: flex;
    align-items: stretch;
    gap: var(--s-3);
    min-width: 0;
  }

  /* Search lives in row 1 beside the actions — a single quiet control. */
  .search {
    display: inline-flex;
    align-items: center;
    gap: var(--s-2);
    width: 230px;
    height: 34px;
    padding: 0 11px;
    background: var(--panel-fill);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-3);
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .search:focus-within { border-color: var(--accent); }
  /* THE RING THE `/` KEY EARNED. `.search input { outline: none }` sat here
     with the same specificity as app.css's `input:focus-visible` rule and,
     being later in the cascade, won — so the one field in this route that a
     keyboard user reaches by shortcut (`/`, keydown handler above) had NO
     focus ring at all. The border tint on :focus-within is not a substitute:
     it fires on a mouse click too, and a 1px hue shift on a pill that is
     already outlined is not a "you are here".
     The ring goes on the WRAPPER, not the borderless input inside it — a
     2px outline drawn around a transparent input floating inside a pill
     reads as a box inside a box. Nothing clips it: .cmd-bar is a flex row
     with no overflow rule, so the 2px offset has room. */
  .search:has(input:focus-visible) {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }
  .search input {
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    outline: none;
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
  }
  .search input::placeholder { color: var(--ink-3); }

  /* ───────── Folder tabs — quiet editorial text-tabs ─────────
     A hairline baseline runs the full width; the active tab is marked by a
     2px cobalt underline sitting ON that baseline. No track, no pills, no
     filled state — the ink weight and the rule carry it. Momentum-scrolls
     when eleven folders outrun the row. */
  /* The phone control. Hidden from 721px up, where the rail fits and direct
     switching beats opening a sheet. */
  .folder-pick, .cmd-bar-acts { display: none; }
  .bar-icon {
    appearance: none; cursor: pointer; font: inherit;
    width: 44px; min-height: 44px;
    display: inline-flex; align-items: center; justify-content: center;
    border-radius: var(--r-sm); border: 1px solid var(--line-2);
    background: rgba(15, 23, 42, 0.048); color: var(--ink-2);
  }
  .bar-icon:active { background: rgba(15, 23, 42, 0.12); }
  .bar-icon-go { color: var(--cwc-cobalt-2); border-color: var(--accent-edge); background: var(--accent-fill); }
  /* A field-shaped search: the app bar above has its own magnifier (search
     everything), and two bare magnifiers one above the other read as one
     control drawn twice. This one says what it searches by looking like the
     box it opens. */
  .bar-search { width: auto; padding: 0 14px 0 12px; gap: 7px; min-width: 104px; justify-content: flex-start; color: var(--ink-3); }
  .bar-search.open { min-width: 44px; padding: 0; justify-content: center; }
  .bar-search-l { font-size: var(--t-sm); font-weight: 500; }
  .fsheet-h { margin: var(--s-3) var(--s-3) 4px; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .fsheet-h:first-child { margin-top: 0; }
  .fsheet-last { margin-top: var(--s-3); border-top: 1px solid var(--line); padding-top: var(--s-2); }
  .folder-pick-sort { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }

  .fsheet { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .fsheet-row {
    appearance: none; cursor: pointer; font: inherit; width: 100%;
    display: flex; align-items: center; gap: var(--s-3);
    min-height: 52px; padding: 0 var(--s-3);
    border: 0; border-radius: var(--r-sm);
    background: none; color: var(--ink-2); text-align: left;
  }
  .fsheet-row:hover { background: rgba(15, 23, 42, 0.048); color: var(--ink-0); }
  .fsheet-row:active { background: rgba(15, 23, 42, 0.108); }
  .fsheet-row.on { background: var(--accent-fill); color: var(--cwc-cobalt-2); }
  .fsheet-l { flex: 1; font-size: var(--t-sm); font-weight: 700; }
  .fsheet-n {
    font-size: var(--t-xs); font-weight: 800; color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    padding: 2px 0; border-radius: 0;
    background: transparent;
  }
  .fsheet-n.warn { color: var(--ink-0); }
  .fsheet-n.warn::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; background: var(--amber); }

  .folder-tabs {
    display: flex;
    align-items: stretch;
    gap: var(--s-1);
    flex: 1;
    min-width: 0;
    max-width: 100%;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
    box-shadow: inset 0 -1px 0 var(--line);
  }
  .folder-tabs::-webkit-scrollbar { display: none; }
  .ftab {
    appearance: none;
    position: relative;
    background: transparent;
    border: none;
    border-radius: 0;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 500;
    padding: 8px 10px 9px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    white-space: nowrap;
    flex: none;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ftab::after {
    content: '';
    position: absolute;
    left: 6px; right: 6px; bottom: 0;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: transparent;
    transition: background var(--d-fast) var(--ease-out);
  }
  .ftab:hover { color: var(--ink-1); }
  .ftab.on { color: var(--ink-0); font-weight: 600; }
  .ftab.on::after { background: var(--cwc-cobalt); }
  .ftab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  .ftab-l { white-space: nowrap; }
  .ftab-n {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .ftab.on .ftab-n { color: var(--ink-2); }
  /* Unread is attention, not failure — cobalt, matching the thread rows.
     Red stays reserved for overdue / broken states. */
  .ftab-n.warn { color: var(--cwc-cobalt-2); }

  /* ───────── The deck ───────── */
  .deck {
    flex: 1;
    /* Floor keeps the workspace usable when the band + a short window would
       otherwise crush the panes to nothing (the .comms scroll takes over). */
    min-height: 440px;
    display: grid;
    /* One flex pane: the list and the rail are fixed rails, the conversation
       absorbs every pixel of window variance so line lengths never move. */
    grid-template-columns: 372px minmax(560px, 1fr) 320px;
    gap: var(--s-3);
    padding: var(--s-4) var(--s-6) var(--s-5);
  }
  .cell {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* ───────── Reply radar — pinned lanes above the inbox ─────────
     Quiet editorial sections: hairline-ruled headers with counts, flat
     hairline-separated rows. No card chrome — the lanes sit on the canvas
     and the ThreadList pane below keeps its walls. */
  .radar {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    margin-bottom: var(--s-3);
  }
  .lane { display: flex; flex-direction: column; }
  .lane-head {
    display: flex;
    align-items: baseline;
    gap: 7px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .lane-title {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--ink-2);
    margin: 0;
  }
  .lane-count {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .lane-rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .lane-rows > li + li { border-top: 1px solid var(--line); }
  .lane-row {
    appearance: none;
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--s-2);
    background: transparent;
    border: none;
    border-radius: 0;
    padding: 8px 4px;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .lane-row:hover { background: rgba(15, 23, 42, 0.042); }
  }
  /* THE FILL WAS BEHIND (hover: hover) AND NOTHING TOOK ITS PLACE.
     .lane-row is the radar's "needs a reply / gone quiet" row and .wave-main
     is the campaign strip beside it. Both are re-styled into 44px touch chips
     at the phone breakpoint — i.e. they are explicitly meant to be tapped —
     and both had their only fill inside a hover query, which a finger never
     matches. What a thumb actually got was app.css's global `opacity: 0.85`
     on a full-width row: the row FLICKERS rather than depresses, which reads
     as a repaint glitch, not as "received".
     Same fill the hover paints, landing on contact. */
  .lane-row:active { transition-duration: 0s; background: rgba(15, 23, 42, 0.09); }
  .lane-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .lane-name {
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
    max-width: 45%;
  }
  .lane-preview {
    flex: 1;
    min-width: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The quiet lane's fact IS the payload — money + silence, right-aligned. */
  .lane-fact {
    flex: 1;
    min-width: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  /* Waiting time — the tone lives in the figure itself, not in a pill.
     Same vocabulary as the thread rows' trailing time. */
  .age {
    flex-shrink: 0;
    font-size: var(--t-label);
    font-weight: 500;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    color: var(--ink-3);
  }
  .age[data-tone="green"] { color: var(--ink-3); }
  .age[data-tone="amber"] { color: var(--ink-0); font-weight: 600; }
  .age[data-tone="red"] { color: var(--ink-0); font-weight: 600; }
  .lane-more {
    margin: 5px 4px 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
  }

  /* ───────── Campaign wave strip ─────────
     One hairline-ruled line between the radar and the inbox: the blast that
     is currently filling the list, what it did, and the two ways out of it
     (work it alone, or open the campaign record). Flat fills, one cobalt dot,
     no card — it belongs to the canvas the lanes sit on, not to the pane
     below it. NOTHING MOVES UNDER THE CURSOR: hovering changes the fill of
     the still row, and only the trailing verb changes ink. */
  .wave {
    flex-shrink: 0;
    display: flex;
    align-items: stretch;
    gap: 2px;
    margin-bottom: var(--s-3);
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
  }
  .wave-main {
    appearance: none;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    background: transparent;
    border: none;
    border-radius: 0;
    padding: 9px 6px 9px 8px;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .wave-main:hover { background: var(--bg-3); }
  }
  .wave-main:active { transition-duration: 0s; background: var(--bg-3); }
  .wave-main:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .wave-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--accent);
    flex: none;
  }
  .wave-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 40%;
    flex: none;
  }
  .wave-facts {
    flex: 1;
    min-width: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wave-facts .num { color: var(--ink-1); }
  .wave-facts .num.bad { color: var(--ink-0); font-weight: 600; }
  .wave-act {
    flex: none;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--accent);
    white-space: nowrap;
  }
  /* Working the wave: the strip holds the cobalt rail for as long as the
     filter is on, so the shortened list below is never a mystery. */
  .wave.on { border-left: 2px solid var(--accent); }
  .wave.on .wave-name { color: var(--ink-0); }
  .wave-open {
    appearance: none;
    width: 34px;
    flex: none;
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
  @media (hover: hover) {
    .wave-open:hover { color: var(--ink-0); background: var(--bg-3); }
  }
  .wave-open:active { transition-duration: 0s; color: var(--ink-0); background: var(--bg-3); }
  .wave-open:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  /* ───────── Run-in-flight strip ─────────
     The wave strip's twin, one step quieter: the wave is a thing you WORK
     (the whole row is a button), a run is a thing you are TOLD (a sentence,
     with one way into the record). So the line itself is not a control and
     only the trailing verb is — and it inherits .wave wholesale, hairlines
     and spacing included, so the two strips are the same object at two
     volumes rather than two designs. */
  .run-line {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 9px 6px 9px 8px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
  }
  .run-txt {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .run-who { color: var(--ink-1); font-weight: 600; }
  .run-open { width: auto; padding: 0 10px; color: var(--accent); }
  .run-verb { font-size: var(--t-label); font-weight: 500; }
  @media (hover: hover) {
    .run-open:hover { color: var(--accent); background: var(--bg-3); }
  }
  .run-open:active { color: var(--accent); background: var(--bg-3); }

  /* ───────── Jump to latest ─────────
     The counterweight to "never yank the reader": while you're up in the
     history the canvas holds absolutely still, and arrivals collect here
     instead. Floats above the composer on --convo-foot — the live composer
     height, published by the stickToBottom action — so it clears the send row
     whether the composer is one line or wearing three rows of smart replies. */
  .cell-convo { position: relative; }
  .jump {
    position: absolute;
    left: 50%;
    bottom: calc(var(--convo-foot, 120px) + 12px);
    z-index: 4;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 34px;
    padding: 0 12px;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    /* Controls are 10px across the deck. This one floats, but a floating
       control is still a control — the pill it used to wear was the only
       one in Comms and read as a different family. */
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    /* A floating object over the canvas — the one place a real shadow earns
       its keep (same allowance as the rail sheet). */
    box-shadow: 0 12px 32px -14px rgba(15, 23, 42, 0.17);
    animation: jumpIn var(--d-norm) var(--ease-out);
  }
  @keyframes jumpIn {
    from { opacity: 0; transform: translate(-50%, 10px); }
    to   { opacity: 1; transform: translate(-50%, 0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .jump { animation: none; }
  }
  .jump:active { background: var(--bg-2); }
  .jump:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .jump-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--cwc-cobalt);
    flex: none;
  }
  .jump-l { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }

  /* ───────── New message modal ───────── */
  .nm-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay-action);   /* a compose sheet: above the guide and any drill */
    background: rgba(15, 23, 42, 0.33);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--s-4);
    /* The keyboard shrinks the room the centered dialog has — dvh doesn't
       see the iOS keyboard, --comms-kb does. Recentres the modal in the
       space that's actually visible (tablet widths keep this layout). */
    padding-bottom: calc(var(--s-4) + var(--comms-kb, 0px));
  }
  .nm-modal {
    width: min(460px, 100%);
    max-height: min(640px, calc(100dvh - var(--comms-kb, 0px) - var(--s-6)));
    overflow-y: auto;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 32px 80px -20px rgba(15, 23, 42, 0.18);
    display: flex;
    flex-direction: column;
    outline: none;
  }
  .nm-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s-3);
    padding: var(--s-5) var(--s-5) var(--s-3);
  }
  .nm-head h3 {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    margin: 0;
  }
  /* Dialog close — the deck's top icon-button size (24 / 28 / 32), same as
     .ic-btn in the conversation header and .rail-close on the sheet. */
  .nm-close {
    appearance: none;
    width: 32px; height: 32px;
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
  .nm-close:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.072); }
  .nm-body {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    padding: var(--s-2) var(--s-5) var(--s-4);
  }
  .nm-field { display: flex; flex-direction: column; gap: 5px; }
  .nm-field > span {
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .nm-dim { color: var(--ink-3); font-weight: 500; letter-spacing: 0; }
  .nm-field input,
  .nm-field textarea {
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-base);
    padding: 11px 13px;
    resize: vertical;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .nm-field input::placeholder,
  .nm-field textarea::placeholder { color: var(--ink-3); }
  .nm-field input:focus,
  .nm-field textarea:focus { border-color: var(--accent); }
  /* This modal has an explicit Tab trap (see the keydown handler), so the
     keyboard is the EXPECTED way through it — and a blanket `outline: none`
     used to sit in the block above, outranking app.css's
     `input:focus-visible` by source order and leaving the trapped Tab cycle
     with nothing but a border tint that a mouse click paints too. The
     outline is now suppressed only for a pointer focus; a keyboard focus
     keeps the app's ring. Drawn inset (-1px) because .nm-modal scrolls
     (overflow-y: auto) and an outward 2px offset clips at the pane edge. */
  .nm-field input:focus:not(:focus-visible),
  .nm-field textarea:focus:not(:focus-visible) { outline: none; }
  .nm-field input:focus-visible,
  .nm-field textarea:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
  /* 24px, growing only to 36px on a phone — never the floor — on the control
     that UNLINKS the matched client inside the send-SMS modal. A near-miss
     there does not just annoy: it sends the text to an unmatched number, so
     the message lands with no record attached to it. The glyph stays small
     (the matched chip is a compact strip and a 44px × would break it); the
     halo takes the real target to 44 square. */
  .nm-why {
    margin-right: auto;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    align-self: center;
    line-height: 1.4;
  }
  .nm-results {
    display: flex;
    flex-direction: column;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    overflow: hidden;
  }
  .nm-results > * + * { border-top: 1px solid var(--line); }
  .nm-result {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: 0;
    padding: 9px var(--s-3);
    font: inherit;
    color: inherit;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-2);
    text-align: left;
    transition: background var(--d-fast) var(--ease-out);
  }
  .nm-result:hover { background: rgba(15, 23, 42, 0.054); }
  .nm-result-name { font-size: var(--t-sm); font-weight: 500; color: var(--ink-0); }
  .nm-result-phone { font-size: var(--t-label); color: var(--ink-3); }
  /* To: a field until it's somebody, then that somebody as a chip. */
  .nm-to {
    display: flex; align-items: center; gap: var(--s-2);
    min-height: 48px; padding: 4px 6px 4px 13px;
    background: var(--bg-0); border: 1px solid var(--line-2); border-radius: var(--r-md);
  }
  .nm-to:focus-within { border-color: var(--accent); }
  .nm-to-l { font-size: var(--t-sm); font-weight: 500; color: var(--ink-3); flex: none; }
  /* The app's field styling (fill, ring) is the WRAPPER's job here — the
     input inside it is bare, or it draws a second box within the first. */
  .nm-to input { flex: 1; min-width: 0; appearance: none; background: transparent !important; border: 0 !important; box-shadow: none !important; outline: none !important; border-radius: 0; color: var(--ink-0); font: inherit; font-size: var(--t-base); padding: 8px 0; min-height: 0; }
  .nm-to:has(input:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
  .nm-to input::placeholder { color: var(--ink-3); }
  .nm-chip { display: inline-flex; align-items: center; gap: 8px; min-width: 0; padding: 4px 4px 4px 4px; border-radius: 999px; background: var(--accent-fill); border: 1px solid var(--accent-edge); }
  .nm-chip-ava, .nm-result-ava { width: 26px; height: 26px; border-radius: 50%; flex: none; display: inline-flex; align-items: center; justify-content: center; color: #fff; font-size: 11px; font-weight: 700; }
  .nm-chip-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nm-chip-sub { font-size: var(--t-xs); color: var(--ink-2); white-space: nowrap; }
  .nm-chip-x { appearance: none; width: 28px; height: 28px; border-radius: 50%; border: 0; background: rgba(15, 23, 42, 0.096); color: var(--ink-1); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex: none; }
  .nm-result { justify-content: flex-start; width: 100%; }
  .nm-result:disabled { opacity: 0.5; cursor: default; }
  .nm-result-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
  .nm-result-sub { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nm-results { list-style: none; margin: 0; padding: 0; }
  .nm-known { margin: 0; font-size: var(--t-xs); color: var(--ink-2); }
  .nm-quick { display: flex; gap: 4px; flex-wrap: wrap; }
  .nm-quick-pill {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 10px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .nm-quick-pill:hover { background: rgba(15, 23, 42, 0.06); color: var(--ink-0); border-color: var(--line-2); }
  .nm-foot {
    display: flex;
    justify-content: flex-end;
    gap: var(--s-2);
    padding: var(--s-3) var(--s-5) var(--s-5);
    border-top: 1px solid var(--line);
  }

  /* ───────── Context slide-over (rail sheet) ───────── */
  .rail-scrim {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    background: rgba(15, 23, 42, 0.3);
    /* It IS a target — it is how the sheet gets dismissed on tablet and
       phone — so it says so with a cursor and answers a press by deepening.
       A dismiss surface that looks identical while you push on it is how a
       person concludes the sheet is stuck and starts hunting for an ×. */
    cursor: pointer;
    transition: background-color var(--d-fast) var(--ease-out);
  }
  .rail-scrim:active { transition-duration: 0s; background: rgba(15, 23, 42, 0.372); }
  .rail-sheet {
    position: fixed;
    top: 0; right: 0; bottom: 0;
    z-index: calc(var(--z-modal) + 1);
    width: min(360px, 94vw);
    padding: var(--s-3);
    background: var(--panel-2-fill);
    border-left: 1px solid var(--line-2);
    /* Overlay surface — a real drop shadow is allowed here. */
    box-shadow: -24px 0 60px -20px rgba(15, 23, 42, 0.14);
    display: flex;
    flex-direction: column;
    animation: railIn var(--d-norm) var(--ease-out);
  }
  @keyframes railIn {
    from { transform: translateX(24px); opacity: 0; }
    to   { transform: translateX(0);    opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .rail-sheet { animation: none; }
  }
  .rail-sheet :global(.pane-context) { flex: 1; min-height: 0; }
  .rail-close {
    position: absolute;
    top: 10px; right: 10px;
    z-index: 2;
    width: 32px; height: 32px;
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
  .rail-close:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.072); }
  /* Wide screens have the rail in the deck grid — no sheet needed. */
  @media (min-width: 1281px) {
    .rail-scrim, .rail-sheet { display: none; }
  }

  /* ───────── Responsive ───────── */
  @media (max-width: 1500px) {
    .deck { grid-template-columns: 336px minmax(480px, 1fr) 300px; }
  }
  /* 1281–1460: the three rails above add to 1188px with the deck's own gaps
     and padding, and the main column is 1110 at 1366 — the client rail was
     hanging 68px past the right edge with its figures cut ("Cla…", "E-tr").
     The list and the rail each give a little and the conversation loses its
     floor: it is the one pane built to absorb the variance. */
  @media (max-width: 1460px) and (min-width: 1281px) {
    .deck { grid-template-columns: 320px minmax(0, 1fr) 280px; }
  }
  @media (max-width: 1280px) {
    /* The rail drops first (it demotes to the slide-over sheet); the list
       holds its clamp and the conversation keeps absorbing the variance. */
    .deck { grid-template-columns: 320px minmax(0, 1fr); }
    .cell-context { display: none; }
  }
  @media (max-width: 900px) {
    /* ═══════════════════════════════════════════════════════════════════
       PHONE — one screen at a time, and it behaves like one.

       The list and the conversation are two SCREENS, not two columns. Both
       stay mounted (a `display:none` swap resets the list's scroll offset to
       the top every single time you come back — the single worst thing about
       the old model); the one you aren't on is pushed a screen away, made
       inert, and clipped.
       ═══════════════════════════════════════════════════════════════════ */

    /* (The keyboard margin lives on the base .comms rule now — tablets
       above 900px raise the same keyboard.) */

    /* Landscape notch: the band's gutters clear the inset instead of tucking
       the title or the last folder underneath it. */
    /* MEASURED 2026-08-31 on 375x812: 129px of band above a 77px pane
       header = 206px, 25% of the phone, before one conversation is on
       screen. 24px of that was the band's own vertical air and the gap
       between its two rows.

       Top drops to --s-2 and BOTTOM TO ZERO: the folder strip carries its
       own hairline (`.folder-tabs` box-shadow) and the band carries a
       border-bottom, so padding under the tabs was a third separator
       between two lines that were already separated. The tabs keep their
       44px hit area — `.ftab` owns that, not this padding. */
    .comms-band {
      padding: var(--s-2)
               max(var(--s-4), env(safe-area-inset-right, 0px))
               0
               max(var(--s-4), env(safe-area-inset-left, 0px));
      gap: var(--s-2);
    }
    .cmd-title { font-size: var(--t-lg); }
    /* The band belongs to the LIST screen. Inside a conversation it hands its
       ~140px of title, vitals, search and folder rail back to the messages —
       the way every phone messaging app gives the thread its own screen. */
    .comms[data-pane="convo"] .comms-band { display: none; }
    /* An email open on a phone owns the screen too (EmailDeck sets this). */
    :global(body.comms-email-reader) .comms-band { display: none; }

    /* ── Collapsing command band ──
       On the list screen the band is a HEADER, not furniture. Two halves:

         • the folder rail pins. `position: sticky` inside the route's own
           scrolling root, per the spec's CSS-first rule — it earns its keep
           on short/landscape viewports where .comms genuinely scrolls.
         • the identity row (title · vitals · search · actions) folds away on
           the first real scroll of the thread list and comes back at the top,
           the large-title behaviour every phone inbox has. The list is its
           own scroller, so the rail has nothing to stick to there — this is
           the documented fallback, driven by the list's own scroll offset.

       ~100px handed back to the rows, and nothing is lost: scroll to the top
       and search, vitals and New are exactly where they were. */
    .cmd-bar {
      position: sticky;
      top: 0;
      z-index: 5;
      background: var(--bg-0);
    }
    /* THE FOLD, WITHOUT THE GUESSED CAP.
       This used to animate `max-height` from a generous 260px down to 0. The
       band's real height is around 150px, so the first ~40% of every ease was
       spent collapsing pixels that were never there: the fold looked like it
       started LATE and then snapped, which is the classic max-height artefact
       and reads as a stutter rather than a fold.
       `grid-template-rows: 1fr -> 0fr` on a one-item grid interpolates the
       element's ACTUAL height with no cap to guess, so the whole duration is
       real travel. The child needs `min-height: 0` or a grid item refuses to
       shrink below its content — that one line is the entire trick. Both the
       old form and this one relayout per frame (there is no composited way to
       collapse flow height); the difference is that the motion is now honest
       for its full duration.
       .cmd-fold is a wrapper added solely for this: a grid needs a container
       and .comms-band is a flex column carrying two other rows. */
    .cmd-fold {
      display: grid;
      grid-template-rows: 1fr;
      overflow: hidden;
      transition: grid-template-rows var(--d-norm) var(--ease-out),
                  opacity var(--d-fast) var(--ease-out),
                  visibility 0s linear 0s;
    }
    .cmd-fold > .cmd-top { min-height: 0; }
    /* visibility (delayed to the end of the fold, so it doesn't blink) takes
       the folded controls out of the tab order too — a zero-height search
       field you can still Tab into is a trap. */
    .comms[data-band="lifted"] .cmd-fold {
      grid-template-rows: 0fr;
      opacity: 0;
      pointer-events: none;
      visibility: hidden;
      transition: grid-template-rows var(--d-norm) var(--ease-out),
                  opacity var(--d-fast) var(--ease-out),
                  visibility 0s linear var(--d-norm);
    }
    .comms[data-band="lifted"] .comms-band { gap: 0; }
    @media (prefers-reduced-motion: reduce) {
      .cmd-fold { transition: none; }
    }

    .deck {
      grid-template-columns: minmax(0, 1fr);
      /* ONE definite row. The panes scroll inside it; without this the two
         stacked cells could size the row to their content and push the
         composer below the fold. */
      grid-template-rows: minmax(0, 1fr);
      /* ═══ FULL BLEED. THE 66 MISSING PIXELS. ═══
         MEASURED 2026-08-31 on 375x812: the thread list rendered 309px wide.
         Three containers each took their own inset off a 375px screen —
         this deck's 16px gutters, then `.atlas-panel.pane`'s 16px card
         padding, then the card's 1px hairline, twice over. 66px, or one
         character in six, spent on the fact that a DESKTOP three-column deck
         wants walls between its columns. On a phone there is one column and
         nothing to wall it off from, so every preview truncated at ~25
         characters and the operator's words about it were "I can't find any
         messages, it's just a big list".

         The gutters do not move down to the cells — they are DELETED on the
         list screen (ThreadList strips the card at 720px to match) and the
         list runs to the edges the way every phone inbox does. The rows keep
         their own 14px lead-in, which is the gutter that was actually doing
         the reading work all along.

         The conversation is NOT full-bleed: it takes the same 16px back on
         itself below, so ConversationPane's geometry is unchanged to the
         pixel. Vertical goes too — 28px of air above and below a list that
         is already bounded by the band's hairline above and the tab bar
         below. */
      padding: 0;
      /* Phones: fill the remaining viewport exactly so the composer stays
         on-screen — the 440px desktop floor pushed it below the fold on
         shorter phones. 380px only kicks in on very short viewports
         (landscape), where the page scroll takes over instead of clipping. */
      min-height: 380px;
      position: relative;
      /* The parked pane is clipped, never reachable by a stray sideways
         scroll. `clip` (not `hidden`) so the Y axis stays visible and the
         deck never becomes a second scroll container. */
      overflow-x: clip;
    }
    @supports not (overflow-x: clip) {
      .deck { overflow-x: hidden; }
    }
    /* Reading a thread: no floor. Whatever height is left is the thread's,
       so Send is always on screen — even on a short phone with the keyboard
       up, which is exactly when a floor would bury it. */
    .comms[data-pane="convo"] .deck { min-height: 0; }

    /* Both screens live in the same grid cell, stacked. --pane-t is the
       transition duration: the swipe action drops it to 0s while a finger is
       down so the pane tracks the touch, and hands it back for the release. */
    .cell-threads, .cell-convo {
      grid-area: 1 / 1;
      position: relative;
      /* Opaque: the parked screen sits directly behind the live one. */
      background: var(--bg-0);
      transition: transform var(--pane-t, var(--d-norm)) var(--ease-out);
    }
    .cell-threads { z-index: 1; }
    .cell-convo   { z-index: 2; }
    /* The deck stopped padding, so the conversation pads itself — the same
       max(--s-4, inset) the deck used to apply, now on the one cell that
       still wants it. The `[data-mobile-pane="convo"]` rule further down
       restates all four sides for the notch case and wins there; this is the
       parked state and the base every phone lands on. */
    .cell-convo {
      /* Notch only — no --s-4 floor. See the [data-mobile-pane="convo"] rule
         below for why: a side gutter on the PANE narrows every bubble and
         buys nothing once the deck is full-bleed. Kept identical to that rule
         so the pane does not change width as it slides in. */
      padding-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px);
      box-sizing: border-box;
    }

    /* ─── THE NOTCH, WHEN THE CHROME IS GONE ─────────────────────────────
       Shell hides .topbar AND .bottom-nav while body.comms-convo is set, so
       the thread gets the whole viewport. But the topbar was the ONLY thing
       padding for the notch, and index.html declares
       apple-mobile-web-app-status-bar-style: black-translucent — which means
       the page renders UNDER the status bar by design and every top-anchored
       element is responsible for pushing itself back down. With the topbar
       gone and nothing here taking over, the conversation header (back
       button, customer name, call) rendered beneath the clock and the notch,
       and the composer ran into the home indicator. That is the "cut off"
       Sam reported on a real iPhone.

       It was invisible in every check we ran because a resized desktop
       window resolves env(safe-area-inset-*) to 0 — see
       docs/mobile-why-it-keeps-missing.md.

       The pane takes over the insets it just inherited. Only while the
       conversation is up: on the list screen the chrome is back and
       carrying its own, and doubling them would inset the list twice. */
    .deck[data-mobile-pane="convo"] .cell-convo {
      padding-top: env(safe-area-inset-top, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
      /* ─── NO SIDE GUTTER ON A PHONE ──────────────────────────────────────
         This used to floor the horizontal inset at --s-4, to keep "parity"
         with the gutter the deck supplied before it went full-bleed. That
         parity was worth keeping right up until the list stopped having one:
         measured, it rendered the conversation 343px wide inside a 375px
         viewport, which is the same nested-inset problem that made the thread
         list unreadable (66px of a 375px screen lost to three boxes each
         adding their own padding).
         A phone conversation is edge to edge. The bubbles carry their own
         margins, which is where the breathing room belongs — a gutter on the
         PANE just narrows every bubble and buys nothing. Only the notch gets
         an inset now, and env() is 0 in a browser, so this is 0 on a phone
         with no notch and exactly the notch width on one that has it. */
      padding-left: env(safe-area-inset-left, 0px);
      padding-right: env(safe-area-inset-right, 0px);
      box-sizing: border-box;
    }
    /* Keyboard up: the keyboard covers the home indicator, and the existing
       --comms-kb inset on .comms already reserves that space. Keeping the
       bottom safe-area on top of it would lift the composer off the keyboard
       by an extra ~34px. The keyboard owns the bottom edge while it is up. */
    :global(body.kb-open) .deck[data-mobile-pane="convo"] .cell-convo {
      padding-bottom: 0;
    }

    /* List screen — the conversation waits one screen to the right.

       WHY IT IS STILL MOUNTED, since the layout dump makes it look like a
       bug: `display: none` on the parked pane resets its scroll offset every
       single time, which is the worst thing about the model this replaced
       (see the block header). It stays in the DOM and stays a screen away —
       clipped by the deck, `inert` in the markup, pointer-events off.

       So a layout dump showing `cell-convo` at x=359 is this rule working,
       not the desktop deck leaking onto a phone: it is push navigation whose
       parked screen is kept alive on purpose. What it must never do is take
       WIDTH off the live screen, and after the full-bleed change above it
       does not — both cells are `grid-area: 1 / 1` in a zero-padding deck,
       so the list is the full 375 and the conversation is a screen to the
       right of it rather than a column beside it.

       (`content-visibility: hidden` would additionally skip its paint. Not
       taken: this pane hosts `stickToBottom`, which measures a scroller, and
       a measurement taken against a skipped subtree returns zero. That is a
       change that needs a real handset before it ships — see
       docs/mobile-why-it-keeps-missing.md.) */
    .deck[data-mobile-pane="threads"] .cell-convo {
      transform: translateX(100%);
      pointer-events: none;
    }
    /* Conversation screen — the list rests a short parallax step behind it,
       the depth cue that makes the pop read as "coming back". */
    .deck[data-mobile-pane="convo"] .cell-threads {
      transform: translateX(calc(-22% + var(--swipe, 0) * 22%));
      pointer-events: none;
    }
    /* Depth. The parked list already steps back 22%; this is the other half
       of the iOS cue — it also goes DARK under the conversation, and lightens
       in step with the finger as the edge-drag brings it forward. Pure CSS:
       --swipe is the same 0…1 the swipeBack action already publishes on the
       deck, so the dim tracks the drag frame-for-frame and rides the same
       projected release time (--pane-t) as the panes themselves.
       Fallback 0 = at rest under a conversation, fully dimmed (the parallax
       rule above reads the same var the same way). */
    .cell-threads::after {
      content: '';
      position: absolute;
      inset: 0;
      z-index: 3;
      background: #000;
      opacity: 0;
      pointer-events: none;
      transition: opacity var(--pane-t, var(--d-norm)) var(--ease-out);
    }
    .deck[data-mobile-pane="convo"] .cell-threads::after {
      opacity: calc((1 - var(--swipe, 0)) * 0.35);
    }
    @media (prefers-reduced-motion: reduce) {
      .cell-threads::after { transition: none; }
    }
    /* The live conversation carries NO transform at rest — deliberately no
       var() fallback here, so with --swipe unset this whole declaration is
       invalid-at-computed-value-time and resolves to `none`. A transform (even
       translateX(0)) would make this cell the containing block for any
       position:fixed overlay the pane renders (the book-from-conversation
       modal), and pin it to the pane box instead of the viewport. During an
       edge-drag --swipe is set, the transform switches on, and the modal
       can't be open anyway. */
    .deck[data-mobile-pane="convo"] .cell-convo {
      transform: translateX(calc(var(--swipe) * 100%));
    }
    @media (prefers-reduced-motion: reduce) {
      .cell-threads, .cell-convo { transition: none; }
    }

    /* Every scroller on the phone: momentum, and a hard stop at its own
       edges so a flick through messages never drags the page, the pane
       behind it, or the sheet it's sitting in. */
    .comms,
    .comms :global(.tl-list),
    .comms :global(.cv-scroll),
    .rail-sheet :global(.panel-body) {
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-y: contain;
      scroll-behavior: auto;   /* jumps are driven explicitly in JS */
    }

    /* ═══ THE PHONE INBOX RECLAIM ═══════════════════════════════════════
       MEASURED on a 375x812 phone before this block: 497px of chrome above
       the first conversation - 61% of the screen - leaving FOUR rows visible.
       Working sixty campaign replies four at a time is what "it's super hard
       to get through everything" actually means.

       Every pixel reclaimed here was showing something ALREADY on screen:

         .cmd-title  "Messages"   - they tapped Comms to get here.
         .cmd-vitals "6 Unread"   - the folder tabs directly below say
                                    "Unread 6". Two readings of one number,
                                    150px apart.
         .radar      the top of the needs-reply lane - which, in the default
                     priority sort, IS row one of the list underneath it.

       None of it is deleted on desktop, where the space is free. On a phone
       the list is the product, so the list gets the screen. Search and the
       two actions stay: search is how you find one person in 200, and New is
       the only way to start a conversation.
       Result: ~150px of chrome, eight rows visible instead of four. */
    .cmd-title,
    .cmd-vitals { display: none; }
    .radar { display: none; }

    /* Stack the two band rows; search grows full width. */
    .cmd-top { flex-direction: column; align-items: stretch; gap: var(--s-2); }
    .cmd-id { align-items: center; gap: var(--s-3); }
    /* ONE ROW, not two. Search and New were wrapping onto separate lines -
       96px for two 44px controls that fit side by side. Search takes the
       space it needs and the actions keep their 44px hit area beside it. */
    .cmd-actions { width: 100%; flex-wrap: nowrap; align-items: center; }
    .cmd-actions :global(.btn) { white-space: nowrap; }
    /* (The folder name and its count are already the LIT TAB two rows up, so
       the pane header repeats them. Hiding that now lives in ThreadList.svelte
       beside `.tl-id` itself — the rule that used to sit here could never
       match: `.tl-id` is ThreadList's scoped class and `.panel-head` is
       Panel's, so neither carried this component's scoping hash and Svelte
       compiled the selector away. It reported as an unused-selector build
       warning while the duplicate count stayed on screen. */
    .search { flex: 1; width: auto; height: 44px; }
    .cmd-actions :global(.btn) { flex-shrink: 0; }
    /* Touch targets — folder tabs reach a 44px hit area. */
    .ftab { min-height: 44px; padding: 11px 10px 12px; }

    /* Radar collapses to compact chip rails — one horizontal scroll line
       per lane so the thread list keeps the screen. */
    .radar { gap: var(--s-2); margin-bottom: var(--s-2); }
    .lane-head { padding-bottom: 4px; }
    .lane-rows {
      flex-direction: row;
      gap: 6px;
      padding-top: 6px;
      overflow-x: auto;
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
    }
    .lane-rows::-webkit-scrollbar { display: none; }
    .lane-rows > li { flex-shrink: 0; }
    .lane-rows > li + li { border-top: none; }
    /* Same recipe as .cv-back — a control sitting on the canvas rather than
       inside a panel: flat fill, hairline, 10px. */
    .lane-row {
      min-height: 44px;
      padding: 8px 12px;
      background: var(--bg-3);
      border: 1px solid var(--line);
      border-radius: var(--r-md);
    }
    .lane-name { max-width: 140px; }
    .lane-preview { display: none; }
    .lane-fact { flex: none; text-align: left; max-width: 180px; }
    .lane-more { margin: 4px 0 0; white-space: nowrap; }

    /* Jump-to-latest is a thumb target like everything else here. */
    .jump { height: 44px; padding: 0 16px; font-size: var(--t-sm); }
  }
  @media (max-width: 720px) {
    /* ═══ ONE BAR, NOT A RAIL ══════════════════════════════════════════════
       Measured at 375x812 before this: the folder rail held 834px of tabs in
       a 343px window, so six of eleven folders were always off-screen. It is
       replaced by a button that NAMES the folder you are in and opens a sheet
       showing all eleven with their counts. Same information, one line, and
       nothing hidden behind a scroll position. */
    .folder-tabs { display: none; }
    .cmd-bar { display: flex; align-items: center; gap: var(--s-2); }
    .cmd-bar-acts { display: inline-flex; gap: 6px; margin-left: auto; }
    /* The row this replaces. .cmd-top held a full-width search field and a
       filled New button; both now live on the folder row as icons, so the
       whole band collapses. The title and vitals were already hidden here. */
    .cmd-fold { display: none; }
    /* Search opens in place, under the row that opened it, and only then. */
    .comms-band :global(.search) { display: none; }
    .comms-band.searching :global(.search) {
      display: flex; width: 100%; order: 9; margin-top: var(--s-2);
    }
    .comms-band.searching .cmd-fold { display: block; }
    .comms-band.searching .cmd-top { display: block; }
    .comms-band.searching :global(.cmd-actions) { display: block; }
    /* ONLY the field comes back. Un-hiding .cmd-actions wholesale brought the
       filled New button with it, so opening search grew a second big blue
       control directly under the field — the opposite of what pressing a
       search icon is asking for. New is already on the bar as an icon, and
       Campaigns is deliberately not a phone surface at all. */
    .comms-band.searching :global(.cmd-actions > *:not(.search)) { display: none; }
    .folder-pick {
      display: inline-flex; align-items: center; gap: 7px;
      min-height: 44px; padding: 0 12px 0 2px;
      appearance: none; cursor: pointer; font: inherit;
      background: none; border: 0; color: var(--ink-0);
    }
    .folder-pick:active { opacity: 0.6; }
    .folder-pick-l { font-size: var(--t-base); font-weight: 800; letter-spacing: -0.01em; }
    .folder-pick-n {
      font-size: var(--t-xs); font-weight: 800; color: var(--ink-3);
      font-variant-numeric: tabular-nums;
    }

    /* The wave strip is two lines on a phone rather than one crushed one:
       the blast's NAME and the way out share the first, the numbers get the
       second to themselves. Both rows are inside one 44px+ target — the whole
       strip is a single button, so there is nothing to aim at. Explicit
       `order` because wrapping must not put the verb below the numbers. */
    .wave-main {
      flex-wrap: wrap;
      row-gap: 2px;
      min-height: 44px;
      padding: 7px 4px 8px 8px;
    }
    .wave-dot   { order: 0; }
    .wave-name  { order: 1; max-width: calc(100% - 130px); }
    .wave-act   { order: 2; margin-left: auto; }
    .wave-facts { order: 3; flex: 1 1 100%; }
    .wave-open  { width: 44px; }
    /* The run strip is one line either way — the sentence truncates rather
       than wrapping, and the verb keeps a thumb-sized target beside it. */
    .run-line { min-height: 44px; }
    .run-open { min-width: 56px; min-height: 44px; }

    /* Folder strip: right-edge fade so the scroll affordance is visible
       (same pattern as app.css .filters). */
    .folder-tabs {
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .search { height: 44px; }

    /* New message reads as a bottom sheet: full width, top corners only,
       sticky footer actions above the home indicator. The sheet rides the
       keyboard too — --comms-kb lifts it clear, so the To field, the body and
       Send are all still reachable while typing. */
    .nm-overlay {
      padding: 0 0 var(--comms-kb, 0px);
      align-items: flex-end;
    }
    .nm-modal {
      width: 100%;
      max-height: min(calc(100dvh - var(--s-6)), 100%);
      overscroll-behavior: contain;
      -webkit-overflow-scrolling: touch;
      border-radius: var(--r-lg) var(--r-lg) 0 0;
      border-left: none;
      border-right: none;
      border-bottom: none;
    }
    .nm-head { padding: var(--s-4) var(--s-4) var(--s-3); }
    .nm-body { padding: var(--s-2) var(--s-4) var(--s-4); }
    .nm-foot {
      position: sticky;
      bottom: 0;
      background: var(--panel-2, var(--bg-2));
      /* Clear the home indicator — but only while it's actually there. With
         the keyboard up the sheet already sits on top of the keys and the
         indicator is behind them, so the inset would just be dead air. */
      padding: var(--s-3) var(--s-4)
               calc(var(--s-3) + max(0px, env(safe-area-inset-bottom, 0px) - var(--comms-kb, 0px)));
    }
    .nm-foot :global(.btn) { flex: 1; }
    .nm-close { width: 44px; height: 44px; }
    .nm-quick-pill { min-height: 44px; padding: 8px 12px; }
    .nm-result { min-height: 44px; }

    /* Context slide-over: respect the home indicator; close reaches 44px. */
    .rail-sheet { padding-bottom: calc(var(--s-3) + env(safe-area-inset-bottom, 0px)); }
    .rail-close { width: 44px; height: 44px; }
  }
  @media (max-width: 560px) {
    /* Vitals are secondary — keep them but compact so the list gets the room. */
    .cmd-vitals { gap: var(--s-3); }
    .vital-n { font-size: var(--t-sm); }
    .cmd-title { font-size: var(--t-md); }
    /* This USED to read "search + two buttons on one 375px row crushed the
       search field to a stub", and that was true - of two buttons. Campaigns
       leaves the phone (below), so exactly ONE button shares this row now,
       and search keeps ~255px of a 343px row, which is not a stub. Taking the
       second line back is 44px, and 44px on this screen is another
       conversation visible. */
    .cmd-actions { flex-wrap: nowrap; gap: var(--s-2); align-items: center; }
    .search { flex: 1 1 auto; min-width: 0; order: -1; }
    .cmd-actions :global(.btn) { flex: 0 0 auto; white-space: nowrap; }
    /* Campaigns leaves the phone. Mass-SMS is not a thumb surface — one
       mis-tap sends to a list — and it stays fully reachable on desktop.
       New keeps the row to itself at full thumb width. */
    .cmd-camp { display: none; }
  }
  @media (max-width: 480px) {
    /* The rail sheet owns the whole screen on small phones. */
    .rail-sheet { width: 100vw; border-left: none; }
  }

  .v2-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .v2-eyebrow { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 13px; font-weight: 600; color: var(--v2-brand, #0a8f5e); }
  .cmd-title.v2-title { margin: 0; font-size: clamp(26px, 3.4vw, 40px); line-height: 1.05; letter-spacing: -0.03em; font-weight: 700; color: var(--v2-ink, #0f172a); }
  .v2-title .v2-m { display: block; color: var(--v2-muted, #64748b); }
  @media (max-width: 720px) { .cmd-title.v2-title { font-size: 26px; } .v2-title .v2-m { font-size: 20px; } }

  /* The assistant deck: in the band on desktop, atop the scrolling list on
     phones (where the band's fold is hidden). */
  .tri-phone { display: none; }
  @media (max-width: 720px) {
    .tri-desk { display: none; }
    .tri-phone { display: block; padding: 0 12px 8px; }
  }
  :global(main) .comms-band.command-band { padding: 8px 28px 0; }
  @media (max-width: 720px) { :global(main) .comms-band.command-band { padding: 8px 14px 0; } }   /* lines up with the inbox rows under it */
  .cmd-vitals { display: none; }

  /* ── v2 folder rail: four primary folders + More ── */
  .folder-tabs { gap: 4px; padding: 4px; border-radius: 14px; background: var(--v2-soft); box-shadow: none; width: max-content; max-width: 100%; }
  .ftab { min-height: 38px; padding: 0 14px; border-radius: 10px; font-size: 14px; font-weight: 600; color: var(--v2-mute); }
  .ftab::after { display: none; }
  .ftab:hover { color: var(--v2-ink); }
  .ftab.on { background: var(--v2-bg); color: var(--v2-ink); box-shadow: var(--v2-sh1); }
  .ftab-n { margin-left: 6px; font-size: 12px; font-weight: 600; color: var(--v2-mute); }
  .ftab-n.warn { color: var(--v2-brand); }
  .ftab-more { position: relative; display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .ftab-more select { appearance: none; border: 0; background: none; font: inherit; color: inherit; padding-right: 2px; cursor: pointer; }
  .ftab-more select:focus-visible { outline: 2px solid var(--v2-brand); outline-offset: 4px; border-radius: 6px; }
</style>
