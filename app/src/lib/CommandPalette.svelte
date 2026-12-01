<script>
  import { onMount } from 'svelte';
  import { directionsUrl } from './maps.js';
  import { store, canManage, isAdminView, scopedJobs, scopedInvoices, scopedClients, shareIdForInvoice } from './store.svelte.js';
  import { jobCut } from './pay.js';
  import { comms, selectThread, formatPhone, threadForPhone } from './comms.svelte.js';
  import { openJob, openClient, openInvoice, openLead, openReports, openOwner, openQuote, openCampaign } from './drills.svelte.js';
  import { navigate, route } from './router.svelte.js';
  import { isInvoicePaid } from './pay.js';
  import { money, moneyExact, relativeDay, fmtTime, invoiceDue, toE164, todayISO, isoOffsetDays, daysSince, daysPastDue, displayCleaner, MOD_KEY, whoLabel } from './format.js';
  import { buildSearchIndex, searchIndex, parseQuery, matchScore } from './search.js';
  import { appOrigin, shareLink } from './env.js';
  // ONE copy routine, app-wide. This file kept a private one whose failure
  // path was a dead end: a WebView or a permissions policy rejects
  // writeText, the operator got "Copy failed" and the number stayed on the
  // screen they could not reach. share.js puts the text itself in a
  // persistent toast with a Copy action instead, so the second attempt runs
  // inside a fresh tap where the clipboard is allowed.
  import { copyText } from './share.js';
  import { toast } from './toast.svelte.js';
  // The overlay kernel's dismissal stack. The palette registers on `window` at
  // app mount — before any drill's Modal effect — so without a ticket in this
  // stack one Escape closed the palette AND the record behind it.
  import { acquireSheet, isTopSheet, spawnSheetGhost } from './Modal.svelte';
  import Icon from './Icon.svelte';

  // Role-scoped data sources: cleaners see ONLY their assigned jobs +
  // matching invoices/clients; admin sees everything. Without this gate,
  // any cleaner could ⌘K → "invoice" and browse the whole AR list.
  const isManager      = $derived(canManage());
  const isAdmin        = $derived(isAdminView());
  const visibleClients = $derived(isManager ? store.clients : scopedClients());
  const visibleJobs    = $derived(isManager ? store.jobs    : scopedJobs());
  const visibleInvoices= $derived(isManager ? store.invoices: scopedInvoices());
  const visibleLeads   = $derived(isManager ? store.leads   : []);
  // Client lookups by id — jobs/invoices/quotes each resolve a client name
  // per row; a Map keeps that O(1) per row instead of an O(clients) scan
  // on every keystroke.
  const clientById     = $derived(new Map(store.clients.map(c => [c.id, c])));
  // Per-client job history, date-ascending — powers "next job" on a client
  // row (the single most-asked question when you look someone up: when are
  // we back?). Lazy like every $derived: never computed while closed.
  const jobsByClient   = $derived.by(() => {
    const m = new Map();
    for (const j of visibleJobs) {
      if (j.clientId == null) continue;
      let a = m.get(j.clientId);
      if (!a) m.set(j.clientId, a = []);
      a.push(j);
    }
    for (const a of m.values()) a.sort((x, y) => String(x.date || '').localeCompare(String(y.date || '')));
    return m;
  });
  // Next scheduled job for a client, else their most recent one (so the row
  // still answers "when were we last there?" for a dormant customer).
  function nextJobFor(clientId) {
    const arr = jobsByClient.get(clientId);
    if (!arr || arr.length === 0) return null;
    const t = todayISO();
    return arr.find(j => String(j.date || '') >= t) || arr[arr.length - 1];
  }

  // Modal opens when window.dispatchEvent(new CustomEvent('cmdk:open'))
  // is called, or via Cmd/Ctrl+K anywhere. Esc closes.
  let open = $state(false);
  let q = $state('');
  let cursor = $state(0);
  let inputEl = $state(null);
  let listEl = $state(null);
  // Overlay-kernel ticket. Plain `let`, not $state — it is only ever read from
  // inside a key handler, never from the template. Same shape ActionMenu uses.
  let layerToken = null;
  // Whatever had focus when the palette opened. Escape hands it back rather
  // than dropping a keyboard user on <body>, which is the same contract
  // ActionMenu keeps with its trigger button.
  let restoreEl = null;

  // Pages — always available. `path` field is used by the role-scope filter
  // below to hide manager-only routes (/leads /crew /comms) for cleaners.
  const PAGES = [
    { key: 'p:dashboard', path: '/dashboard', kind: 'page', label: 'Home',       hint: 'Today, what needs you, the week',  onclick: () => navigate('/dashboard') },
    { key: 'p:calendar',  path: '/calendar',  kind: 'page', label: 'Calendar',   hint: 'Jump to calendar',   onclick: () => navigate('/calendar') },
    { key: 'p:clients',   path: '/clients',   kind: 'page', label: 'Clients',    hint: 'Jump to clients',    onclick: () => navigate('/clients') },
    { key: 'p:jobs',      path: '/jobs',      kind: 'page', label: 'Jobs',       hint: 'Jump to jobs',       onclick: () => navigate('/jobs') },
    { key: 'p:quotes',    path: '/quotes',    kind: 'page', label: 'Quotes',     hint: 'Jump to quotes',     onclick: () => navigate('/quotes') },
    { key: 'p:invoices',  path: '/invoices',  kind: 'page', label: 'Invoices',   hint: 'Jump to invoices',   onclick: () => navigate('/invoices') },
    { key: 'p:leads',     path: '/leads',     kind: 'page', label: 'Leads',      hint: 'Jump to leads',      onclick: () => navigate('/leads') },
    { key: 'p:comms',     path: '/comms',     kind: 'page', label: 'Comms',      hint: 'Texts, calls and replies', onclick: () => navigate('/comms') },
    { key: 'p:crew',      path: '/crew',      kind: 'page', label: 'Crew',       hint: 'Jump to crew',       onclick: () => navigate('/crew') },
    // /admin is admin-only; the role filter below limits its visibility to
    // admin/owner. Sales (Ian) wouldn't see it even if they tried.
    { key: 'p:admin',     path: '/admin',     kind: 'page', label: 'Profit',     hint: 'Revenue, cost and what you keep', onclick: () => navigate('/admin') }
  ];
  // ONE page filter for both the empty state and the search branch. The
  // search branch used to skip the /admin check, so a sales operator who
  // typed "profit" got a row into the owner cockpit.
  // The exclusion list used to name only /leads /crew /comms, so ⌘K handed a
  // cleaner one-keystroke rows into Clients (the whole customer book),
  // Quotes and Invoices (the AR ledger with amounts owed). Those routes now
  // carry their own onMount guards, which is the real fix — but the palette
  // must not advertise a door it knows is locked, or every cleaner learns the
  // app has pages that bounce them. ONE list, and it is the same set the
  // route guards enforce: everything a non-manager cannot manage.
  const MANAGER_ONLY_PAGES = ['/leads', '/crew', '/comms', '/clients', '/quotes', '/invoices'];
  const visiblePages = $derived(
    (isManager ? PAGES : PAGES.filter(p => !MANAGER_ONLY_PAGES.includes(p.path)))
      .filter(p => p.path !== '/admin' || isAdmin)
  );

  // Day sheet / Chase queue live behind window CustomEvents (same rail as
  // quickadd:job → QuickAdds). ONLY the Calendar registers listeners for
  // them — the Dashboard renders both sheets but wires them to its own
  // buttons, never to the events — so the palette must land on /calendar or
  // the action silently does nothing. (It used to hop to /dashboard: both
  // rows were dead from every page except the calendar.)
  function openBrainSheet(evName) {
    if (route.pathname === '/calendar') {
      window.dispatchEvent(new CustomEvent(evName));
    } else {
      navigate('/calendar');
      setTimeout(() => window.dispatchEvent(new CustomEvent(evName)), 350);
    }
  }

  // Action set is role-aware: owner-only actions hide for non-admins.
  // We rebuild this array each render so it tracks role changes.
  const ACTIONS = $derived.by(() => {
    const baseActions = [
      { key: 'a:new-job',    kind: 'action', icon: 'jobs', label: 'New job…',         hint: 'Schedule a new job',         onclick: () => { window.dispatchEvent(new CustomEvent('quickadd:job')); } },
      // Day sheet is for everyone — cleaners get their own scoped run
      // (DaySheet itself applies the same scoping rule as the Dashboard).
      { key: 'a:day-sheet',  kind: 'action', icon: 'sun', label: 'Day sheet',        hint: 'Today’s stops in order, with the weather', onclick: () => openBrainSheet('open:daysheet') },
      // "Manage templates" used to sit HERE, in the everyone list, and its
      // first act is navigate('/comms') — the one route this same file
      // deliberately hides from a non-manager. It landed a cleaner on the
      // message archive by the back door, and now that /comms guards itself
      // it would land them on a bounce instead. It belongs in the manager
      // list below, next to the other Comms-side actions, and only there.
      // The first-run guide, on the same event rail as quickadd:* above. It is
      // in BOTH lists on purpose: the crew track is the half of the guide with
      // no other door, since /settings is owner-only.
      { key: 'a:onboarding', kind: 'action', icon: 'help', label: 'Show me around',   hint: 'Reopen the getting-started guide', onclick: () => { window.dispatchEvent(new CustomEvent('onboarding:open')); } },
      { key: 'a:help',       kind: 'action', icon: 'help', label: 'Help',             hint: 'How-to guides for every screen', onclick: () => { window.dispatchEvent(new CustomEvent('help:open')); } }
    ];
    if (!isManager) return baseActions;
    return [
      { key: 'a:new-job',    kind: 'action', icon: 'jobs', label: 'New job…',         hint: 'Schedule a new job',         onclick: () => { window.dispatchEvent(new CustomEvent('quickadd:job')); } },
      { key: 'a:new-client', kind: 'action', icon: 'client', label: 'New client…',      hint: 'Add a new client',           onclick: () => { window.dispatchEvent(new CustomEvent('quickadd:client')); } },
      { key: 'a:day-sheet',  kind: 'action', icon: 'sun', label: 'Day sheet',        hint: 'Today’s stops in order, with the weather', onclick: () => openBrainSheet('open:daysheet') },
      // Chase queue is the admin work queue — same canManage() gate the
      // Dashboard uses for its Chase queue button.
      { key: 'a:chase-queue',kind: 'action', icon: 'bell', label: 'Chase queue',      hint: 'Overdue money · stalled quotes · cooling leads', onclick: () => openBrainSheet('open:chasequeue') },
      { key: 'a:bulk-sms',   kind: 'action', icon: 'send', label: 'New campaign…',    hint: 'One text to many customers · seasonal offers', onclick: () => { window.dispatchEvent(new CustomEvent('bulksms:open')); } },
      { key: 'a:campaigns',  kind: 'action', icon: 'clock', label: 'Campaign history', hint: 'Past campaigns · drafts · results', onclick: () => { window.dispatchEvent(new CustomEvent('bulksms:open', { detail: { tab: 'history' } })); } },
      { key: 'a:reports',    kind: 'action', icon: 'trending-up', label: 'Open reports',     hint: 'Owner P&L · period filters · CSV export', onclick: () => { openReports(); } },
      { key: 'a:owner',      kind: 'action', icon: 'dollar', label: 'Profit & loss',    hint: 'Money · P&L · AR · activity', onclick: () => { openOwner(); } },
      { key: 'a:templates',  kind: 'action', icon: 'messages', label: 'Manage templates', hint: 'Edit SMS templates',         onclick: () => { navigate('/comms'); setTimeout(() => window.dispatchEvent(new CustomEvent('templates:open')), 300); } },
      { key: 'a:onboarding', kind: 'action', icon: 'help', label: 'Show me around',   hint: 'Reopen the getting-started guide', onclick: () => { window.dispatchEvent(new CustomEvent('onboarding:open')); } },
      { key: 'a:help',       kind: 'action', icon: 'help', label: 'Help',             hint: 'How-to guides for every screen', onclick: () => { window.dispatchEvent(new CustomEvent('help:open')); } },
      { key: 'a:news',       kind: 'action', icon: 'bell', label: 'What’s new',     hint: 'What changed in CrewDocket, and when', onclick: () => { window.dispatchEvent(new CustomEvent('help:open', { detail: { view: 'news' } })); } }
    ];
  });

  // ── Row actions — the connected brain web ────────────────────────────
  // Entity hits carry their one-tap operational moves inline: text / call /
  // directions on people, open-client / directions on jobs, copy-share-link
  // on invoices. An action renders ONLY when the record has the field it
  // needs (no phone → no call glyph). Keyboard: Tab cycles the highlighted
  // row's actions (Shift+Tab reverses), Enter fires the selected one;
  // with nothing selected Enter keeps the existing open-drill default.
  //
  // Hard cap of FOUR glyphs per row: five 44px targets plus the label rail
  // leaves nothing legible at 375px.
  let actionCursor = $state(-1); // -1 = the row's default open

  // Touch has no mouse cursor, so "glyphs render on the row the pointer is
  // over" renders them nowhere at all — call / text / directions were
  // unreachable on the app's PRIMARY device, where the only available move
  // was opening the drill. On `hover: none` every row that has actions
  // carries them; they are already 44px targets, and the Tab selection ring
  // stays keyed to the keyboard cursor so a phone never paints one.
  let touch = $state(false);
  $effect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    try { touch = window.matchMedia('(hover: none)').matches; } catch (_) {}
  });
  // On a phone-width screen a row keeps its LAST TWO glyphs (text and call
  // on a person, which is what a search from a driveway is for). Four 44px
  // targets left the label ~95px, and a job row cut "Frank Sinclair · Today
  // · 1pm" to "Frank Sinclai…" — the when, which is the answer, was the part
  // that fell off. The drill is one tap away for the rest.
  let narrow = $state(false);
  $effect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    let mq;
    const on = (e) => { narrow = e.matches; };
    try { mq = window.matchMedia('(max-width: 480px)'); narrow = mq.matches; mq.addEventListener('change', on); } catch (_) {}
    return () => { try { mq?.removeEventListener('change', on); } catch (_) {} };
  });

  function textAction(phone) {
    // A NON-MANAGER GETS THE PHONE'S OWN COMPOSER, NOT THE IN-APP THREAD.
    //
    // The in-app path below deep-links to /comms, and Comms.svelte bounces a
    // non-manager to /dashboard. So on the crew's primary device this glyph
    // silently threw them off the customer they were standing in front of —
    // the guard closing a door the crew genuinely needs. `sms:` is the same
    // shape callAction already uses for `tel:`: it opens the device's messages
    // app, reaches only the number on a job that is already theirs, and never
    // touches the message archive. This is a rail the cleaner needs and keeps.
    if (!isManager) {
      const e164 = toE164(phone);
      return e164
        ? { key: 'text', icon: 'messages', title: 'Text', href: 'sms:' + e164 }
        : { key: 'text', icon: 'messages', title: 'Text',
            run: () => copyText(formatPhone(phone) || phone, 'Phone') };
    }
    return {
      key: 'text', icon: 'messages', title: 'Text',
      run: () => {
        const t = threadForPhone(phone);
        if (t) {
          // Same ?t= deep-link ChaseQueue/ThreadIntel use — Comms picks it up.
          location.hash = '#/comms?t=' + encodeURIComponent(t.id);
        } else {
          copyText(formatPhone(phone) || phone, 'No thread yet — phone');
        }
      }
    };
  }
  function callAction(phone) {
    return { key: 'call', icon: 'phone', title: 'Call', href: 'tel:' + toE164(phone) };
  }
  function mapAction(address) {
    return {
      key: 'map', icon: 'map-pin', title: 'Directions',
      href: directionsUrl(address), target: '_blank'
    };
  }
  function fireAction(a, row) {
    close();
    if (row) remember(row.recallKey || row.key);
    try {
      if (a.run) a.run();
      else if (a.target === '_blank') window.open(a.href, '_blank', 'noopener');
      else if (a.href) location.href = a.href;
    } catch (e) {
      // A command that threw is a bug in the command, not a sentence the
      // operator can act on: the raw exception said nothing and named
      // nothing. Say what happened and where the same thing still works.
      console.error('[palette]', e);
      toast.error("That command didn't run. Try it from the page instead.");
    }
  }

  // ── Recents — the shortest path to the thing you touched last ────────
  // We persist KEYS only and rebuild the row from live data at render time,
  // so a deleted/renamed record can never come back as a stale ghost, and a
  // cleaner can never recall a row that role-scoping now hides. Pages and
  // actions are deliberately NOT remembered: they already sit two rows down
  // in the same list, and echoing them would just double the empty state.
  const RECENT_KEY = 'v2.cmdk.recent';
  const RECENT_SHOWN = 5;
  const RECALLABLE = /^(c|j|i|l|q|cmp|b|t):/;
  let recentKeys = $state(loadRecents());
  function loadRecents() {
    try {
      const a = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(a) ? a.filter(k => typeof k === 'string' && RECALLABLE.test(k)).slice(0, 24) : [];
    } catch (_) { return []; }
  }
  // The palette's recents used to be only what was picked here. Every drill
  // the app opens now announces itself (drills.svelte.js), and lands in the
  // same list under the key its row builder uses — so "Recent" is what you
  // touched, wherever you touched it. Quotes are keyed by num before id,
  // the way quoteRow keys them; the drill is opened by id-or-num, so the
  // record is looked up to settle the key.
  const RECENT_KIND = { jobId: 'j', clientId: 'c', invoiceId: 'i', leadId: 'l', quoteId: 'q', campaignId: 'cmp' };
  $effect(() => {
    const onOpened = (e) => {
      const key = e?.detail?.key, value = e?.detail?.value;
      const kind = RECENT_KIND[key];
      if (!kind || value == null || value === false) return;
      let id = String(value);
      if (kind === 'q') {
        const qt = (store.quotes || []).find(x => String(x.id) === id || String(x.num) === id);
        if (qt) id = String(qt.num ?? qt.id);
      }
      remember(kind + ':' + id);
    };
    window.addEventListener('drill:opened', onOpened);
    return () => window.removeEventListener('drill:opened', onOpened);
  });
  function remember(key) {
    if (!key || !RECALLABLE.test(key)) return;
    recentKeys = [key, ...recentKeys.filter(k => k !== key)].slice(0, 24);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentKeys)); } catch (_) {}
  }
  function rehydrate(key) {
    const i = key.indexOf(':');
    const kind = key.slice(0, i);
    const id = key.slice(i + 1);
    if (kind === 'c') { const c = visibleClients.find(x => String(x.id) === id); return c ? clientRow(c) : null; }
    if (kind === 'j') { const j = visibleJobs.find(x => String(x.id) === id); return j ? jobRow(j) : null; }
    if (kind === 'i') { const inv = visibleInvoices.find(x => String(x.id) === id); return inv ? invoiceRow(inv) : null; }
    // Everything below is manager-only. `t:` sat ABOVE this line, so a recents
    // list written while an owner was signed in (recents are per-DEVICE, in
    // localStorage — a shared phone or a viewAs session is enough) rebuilt live
    // thread rows for whoever opened the palette next. Recents must never be a
    // second door into data the search index has already been told to withhold.
    if (!isManager) return null;
    if (kind === 't') { const t = (comms.threads || []).find(x => String(x.id) === id); return t ? threadRow(t) : null; }
    if (kind === 'l') { const l = visibleLeads.find(x => String(x.id) === id); return l ? leadRow(l) : null; }
    if (kind === 'q') { const qt = (store.quotes || []).find(x => String(x.num ?? x.id) === id); return qt ? quoteRow(qt) : null; }
    if (kind === 'cmp') { const c = (store.campaigns || []).find(x => String(x.id) === id); return c ? campaignRow(c) : null; }
    return null;
  }

  // ── Row builders — ONE definition per entity kind, shared by search,
  // recents and answers. Before this, each surface hand-rolled its own row
  // shape and they drifted.
  function clientRow(c, s = 0) {
    const nj = nextJobFor(c.id);
    const upcoming = nj && String(nj.date || '') >= todayISO();
    const acts = [
      { key: 'newjob', icon: 'plus', title: 'Book a job for ' + (c.name || 'this client'),
        run: () => window.dispatchEvent(new CustomEvent('quickadd:job', { detail: { clientId: c.id } })) }
    ];
    if (nj) acts.push({
      key: 'nextjob', icon: 'jobs',
      title: (upcoming ? 'Next job · ' : 'Last job · ') + relativeDay(nj.date),
      run: () => openJob(nj.id)
    });
    if (c.phone) acts.push(textAction(c.phone), callAction(c.phone));
    return {
      key: 'c:' + c.id,
      kind: 'client',
      label: c.name || 'Unnamed',
      // Schedule first — "when are we back" beats a phone number you can
      // already dial from the glyph rail two inches to the right.
      hint: [
        nj ? (upcoming ? 'Next ' : 'Last ') + relativeDay(nj.date) : null,
        c.address
      ].filter(Boolean).join(' · '),
      onclick: () => openClient(c.id),
      actions: acts.slice(0, 4),
      _score: s
    };
  }
  function jobRow(j, s = 0) {
    const c = clientById.get(j.clientId);
    const addr = String(j.address || c?.address || '').trim();
    const acts = [];
    if (c) acts.push({ key: 'client', icon: 'client', title: 'Open client', run: () => openClient(j.clientId) });
    if (addr) acts.push(mapAction(addr));
    if (c?.phone) acts.push(textAction(c.phone), callAction(c.phone));
    return {
      key: 'j:' + j.id,
      kind: 'job',
      label: (c?.name || 'Unknown') + ' · ' + relativeDay(j.date) + (j.time ? ' · ' + fmtTime(j.time) : ''),
      // Crew read their pay, never the customer's price — same rule as Jobs.
      hint: (j.service || 'Job') + ' · ' + (isManager ? moneyExact(j.total) : moneyExact(jobCut(j)) + ' your pay'),
      onclick: () => openJob(j.id),
      actions: acts.slice(0, 4),
      _score: s
    };
  }
  function invoiceRow(inv, s = 0) {
    const c = clientById.get(inv.clientId);
    // Same customer link InvoiceDrill builds: legacy portal /?share=inv_NNNN
    // keyed on num (falls back to id — v2 keeps them equal).
    const num = inv.num ?? inv.id;
    const acts = [];
    if (c?.phone) acts.push(textAction(c.phone), callAction(c.phone));
    // Token via shareIdForInvoice — new shares carry a random suffix, so a
    // hand-rolled 'inv_' + pad4 would copy a link that resolves to nothing.
    const shareId = shareIdForInvoice(inv);
    if (shareId) acts.push({
      key: 'share', icon: 'link', title: 'Copy share link',
      // appOrigin() — location.origin unless VITE_APP_ORIGIN is set.
      run: () => copyText(shareLink(shareId), 'Share link')
    });
    return {
      key: 'i:' + inv.id,
      kind: 'invoice',
      label: '#' + inv.id + ' · ' + (c?.name || 'Client'),
      hint: relativeDay(inv.date) + ' · ' + moneyExact(invoiceDue(inv)) + ' · ' + (isInvoicePaid(inv) ? 'paid' : 'open'),
      onclick: () => openInvoice(inv.id),
      actions: acts.slice(0, 4),
      _score: s
    };
  }
  function leadRow(l, s = 0) {
    return {
      key: 'l:' + l.id,
      kind: 'lead',
      label: whoLabel(l),
      hint: (l.service || 'Lead') + ' · ' + (l.status || 'new'),
      onclick: () => openLead(l.id),
      actions: l.phone ? [textAction(l.phone), callAction(l.phone)] : [],
      _score: s
    };
  }
  function quoteRow(qt, s = 0) {
    const c = clientById.get(qt.clientId);
    return {
      key: 'q:' + (qt.num ?? qt.id),
      kind: 'quote',
      label: '#' + (qt.num ?? qt.id) + ' · ' + (qt.clientName || c?.name || 'Unnamed'),
      hint: (qt.title || qt.service || 'Quote') + ' · ' + moneyExact(qt.grand || 0) + ' · ' + (qt.status || 'draft'),
      onclick: () => openQuote(qt.num ?? qt.id),
      _score: s
    };
  }
  function campaignRow(c, s = 0) {
    return {
      key: 'cmp:' + c.id,
      kind: 'campaign',
      label: c.name || 'Campaign',
      hint: (c.status === 'draft' ? 'Draft' : `${c.results?.sent ?? 0} sent`) + ' · ' + (c.audienceLabel || ''),
      onclick: () => openCampaign(c.id),
      _score: s
    };
  }
  function threadRow(t, s = 0) {
    return {
      key: 't:' + t.id,
      kind: 'thread',
      label: t.matchedName || formatPhone(t.phone) || 'Unknown',
      hint: 'Thread · ' + (t.matchedKind || 'unknown'),
      onclick: () => { navigate('/comms'); selectThread(t.id); },
      _score: s
    };
  }

  function messageRow(m, s = 0) {
    const t = m._thread;
    const who = t?.name || 'Conversation';
    const kindWord = m.direction === 'out' ? 'You texted'
                   : m.direction === 'note' ? 'Internal note'
                   : 'They texted';
    return {
      key: 'm:' + m.id,
      kind: 'message',
      label: who,
      hint: [kindWord, relativeDay(m.ts)].filter(Boolean).join(' · '),
      // The bubble itself can't be deep-linked; landing in the conversation
      // with it selected is as close as the Comms surface gets.
      onclick: () => { navigate('/comms'); if (t?.id) selectThread(t.id); },
      _score: s
    };
  }

  // ── The index — one flattening of everything, off the store ───────────
  // ROLE-SCOPING IS ENFORCED BY OMISSION. Every array below is already the
  // scoped one, so a record this viewer may not see is never indexed and
  // therefore cannot be reached by any query, however it is spelled.
  //
  // It rebuilds only when the underlying data changes: `q` is deliberately
  // NOT a dependency, so typing never rebuilds anything. And like every
  // $derived it is lazy — only `results` reads it, and `results` is only read
  // while the palette is open, so a closed palette costs nothing.
  const activeThread = $derived(
    comms.activeThreadId ? (comms.threads || []).find(t => t.id === comms.activeThreadId) : null
  );
  const index = $derived.by(() => buildSearchIndex({
    clients:   visibleClients,
    jobs:      visibleJobs,
    invoices:  visibleInvoices,
    leads:     visibleLeads,
    quotes:    isManager ? (store.quotes || []) : [],
    campaigns: isManager ? (store.campaigns || []) : [],
    // THREADS ARE MANAGER-ONLY, both halves.
    //
    // This used to index thread NAME and phone for every role and blank only
    // the preview text, on the reasoning that name+phone was a preserved
    // feature and "there is no route guard on /comms, only nav visibility".
    // Both halves of that are now wrong:
    //
    //   1. /comms HAS a route guard (Comms.svelte — `if (!canManage())
    //      navigate('/dashboard')`). threadRow's onclick is navigate('/comms'),
    //      so every thread row a cleaner could see was a door that bounced
    //      them — exactly the "advertise a locked door" failure MANAGER_ONLY_
    //      PAGES above exists to prevent.
    //   2. comms.threads is the WHOLE thread list, unscoped. It is one row per
    //      customer who has ever texted the business, carrying their name and
    //      their phone number — including customers this cleaner has never
    //      worked for. scopedClients() exists precisely so a cleaner sees only
    //      the customers attached to a job of theirs; the thread list quietly
    //      handed back the rest of the book through the same search box.
    //
    // Nothing is lost by this: a cleaner has no surface that renders a thread.
    // Their own customers stay reachable — clientRow/jobRow/invoiceRow are
    // scoped and still carry Text and Call (see textAction).
    threads:   isManager ? comms.threads : [],
    messages:  isManager ? comms.activeMessages : [],
    messageThread: activeThread
      ? { id: activeThread.id, name: activeThread.matchedName || formatPhone(activeThread.phone) }
      : null
  }));

  // Search hit → the same row shape every other surface here uses. ONE
  // definition per kind, shared with recents and the answer blocks.
  function rowFor(h) {
    switch (h.kind) {
      case 'client':   return clientRow(h.ref, h.score);
      case 'job':      return jobRow(h.ref, h.score);
      case 'invoice':  return invoiceRow(h.ref, h.score);
      case 'quote':    return quoteRow(h.ref, h.score);
      case 'lead':     return leadRow(h.ref, h.score);
      case 'thread':   return threadRow(h.ref, h.score);
      case 'message':  return messageRow(h.ref, h.score);
      case 'campaign': return campaignRow(h.ref, h.score);
    }
    return null;
  }

  // Pages and actions are UI strings, not records, so they stay out of the
  // index — but they are ranked by the same tier ladder so one law decides the
  // whole list. Scored against the whole phrase first (so the two-word label
  // "Day sheet" still exact-matches "day sheet") and against each parsed term
  // second, slightly discounted.
  function labelScore(label, term, plan) {
    let best = matchScore(label, term);
    for (const t of plan.terms) {
      const s = matchScore(label, t.text) * 0.9;
      if (s > best) best = s;
    }
    return best;
  }

  // ── Answers — the palette replies, it doesn't just route ─────────────
  // Three questions Sam actually asks out loud in a working day:
  //   "who owes me?"      → unpaid · overdue · owed · ar   (+ a number = age floor)
  //   "what's on today?"  → today · tomorrow · route
  //   "who's on nothing?" → unassigned · orphans
  // Each returns a LABELLED block of real rows — openable, with the same
  // action glyphs as a search hit — plus a tail row into the full list when
  // the answer is longer than the block. Deliberately three: every extra
  // keyword is a word the operator has to remember, and the fourth-best
  // question is already a page with a filter on it.
  const ANSWER_MAX = 6;
  // 3-char floor so a single letter can't hijack a name search.
  const wants = (word, t) => t.length >= 3 && word.startsWith(t);
  // daysSince returns Infinity for missing dates; treat undated as brand new
  // so a null date can't pin itself to the top of an "over 30 days" answer.
  const ageOf = (d) => { const a = daysSince(d); return Number.isFinite(a) ? a : 0; };
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  function answerBlock(term) {
    const t = term.toLowerCase().trim();
    const word = (t.split(/[\s,]+/)[0] || '').replace(/[^a-z]/g, '');
    if (!word) return null;
    const numMatch = t.match(/(\d+)/);
    const num = numMatch ? Number(numMatch[1]) : null;

    // ── who owes me ──
    if (isManager && (wants('unpaid', word) || wants('overdue', word) || wants('owed', word) ||
                      wants('owing', word) || wants('outstanding', word) || word === 'ar')) {
      const floor = num ?? 0;
      const hits = visibleInvoices
        .filter(i => !isInvoicePaid(i))
        .map(i => ({ i, age: ageOf(i.date) }))
        .filter(x => x.age >= floor)
        .sort((a, b) => b.age - a.age);
      const total = hits.reduce((s, x) => s + invoiceDue(x.i), 0);
      const group = (floor ? `Unpaid over ${floor} days` : 'Unpaid') + ` · ${hits.length} · ${money(total)}`;
      if (hits.length === 0) {
        return [{ key: 'ans:none', kind: 'action', group,
          label: floor ? `Nothing unpaid past ${floor} days` : 'Nothing outstanding',
          hint: 'Open the invoices cockpit', onclick: () => navigate('/invoices') }];
      }
      const rows = hits.slice(0, ANSWER_MAX).map(x => {
        const r = invoiceRow(x.i);
        const c = clientById.get(x.i.clientId);
        return { ...r, key: 'ans:' + r.key, recallKey: r.key, group,
          label: moneyExact(invoiceDue(x.i)) + ' · ' + (c?.name || 'Client'),
          hint: `#${x.i.id} · ${(() => { const l = daysPastDue(x.i.date); return l == null ? x.age + (x.age === 1 ? ' day' : ' days') + ' old' : l > 0 ? l + (l === 1 ? ' day' : ' days') + ' overdue' : 'not due yet'; })()} · ${relativeDay(x.i.date)}` };
      });
      if (hits.length > ANSWER_MAX) rows.push({ key: 'ans:all-ar', kind: 'page', group,
        label: `See all ${hits.length} in Invoices`, hint: 'Full AR list with aging',
        onclick: () => navigate('/invoices') });
      return rows;
    }

    // ── what's on ──
    if (wants('today', word) || wants('route', word) || wants('tomorrow', word)) {
      const isTom = wants('tomorrow', word);
      const iso = isTom ? isoOffsetDays(todayISO(), 1) : todayISO();
      // Contractor sub-jobs are financial tracking, not dispatch — same
      // filter the Dashboard / Calendar / Jobs list apply.
      const day = visibleJobs
        .filter(j => !j.contractorId && j.date === iso)
        .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
      // A crew member's "today" totals their pay, not the day's prices.
      const total = day.reduce((s, j) => s + (isManager ? (Number(j.total) || 0) : jobCut(j)), 0);
      const group = `${isTom ? 'Tomorrow' : 'Today'} · ${plural(day.length, 'job')} · ${money(total)}${isManager ? '' : ' your pay'}`;
      if (day.length === 0) {
        return [{ key: 'ans:none', kind: 'action', group,
          label: `Nothing booked ${isTom ? 'tomorrow' : 'today'}`,
          hint: 'Open the calendar', onclick: () => navigate('/calendar') }];
      }
      const rows = day.slice(0, ANSWER_MAX).map(j => {
        const r = jobRow(j);
        const c = clientById.get(j.clientId);
        return { ...r, key: 'ans:' + r.key, recallKey: r.key, group,
          label: (fmtTime(j.time) || '—') + ' · ' + (c?.name || 'Unknown'),
          hint: [displayCleaner(j.cleaner) || 'unassigned', j.service, isManager ? moneyExact(j.total) : null].filter(Boolean).join(' · ') };
      });
      if (day.length > ANSWER_MAX) rows.push({ key: 'ans:all-day', kind: 'page', group,
        label: `See all ${day.length} on the calendar`, hint: 'Day view with the full run',
        onclick: () => navigate('/calendar') });
      return rows;
    }

    // ── who's on nothing ──
    if (isManager && (wants('unassigned', word) || wants('orphans', word))) {
      const t0 = todayISO();
      const hits = visibleJobs
        .filter(j => !j.contractorId && !String(j.cleaner || '').trim() && String(j.date || '') >= t0)
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      const total = hits.reduce((s, j) => s + (Number(j.total) || 0), 0);
      const group = `Unassigned · ${plural(hits.length, 'job')} · ${money(total)}`;
      if (hits.length === 0) {
        return [{ key: 'ans:none', kind: 'action', group,
          label: 'Every upcoming job has a name on it', hint: 'Open the jobs list',
          onclick: () => navigate('/jobs') }];
      }
      const rows = hits.slice(0, ANSWER_MAX).map(j => {
        const r = jobRow(j);
        return { ...r, key: 'ans:' + r.key, recallKey: r.key, group };
      });
      if (hits.length > ANSWER_MAX) rows.push({ key: 'ans:all-orph', kind: 'page', group,
        label: `See all ${hits.length} in Jobs`, hint: 'Opens the orphans lane',
        onclick: () => navigate('/jobs?filter=orphans') });
      return rows;
    }

    return null;
  }

  // The help guides, fetched the first time something is typed (they're not
  // needed to open the palette). A match shows under "Help" and opens the
  // guide in the help sheet.
  let helpMod = $state(null);
  $effect(() => {
    if (!open || helpMod || !q.trim()) return;
    import('./help/articles.js').then((m) => { helpMod = m; }).catch(() => {});
  });
  function helpRows(term) {
    if (!helpMod) return [];
    return helpMod.searchHelp(term, 3)
      .filter((a) => isManager || a.crew)
      .map((a) => ({ key: 'h:' + a.slug, kind: 'action', icon: 'help', label: a.title, hint: a.summary, group: 'Help',
        onclick: () => window.dispatchEvent(new CustomEvent('help:open', { detail: { slug: a.slug } })) }));
  }

  const results = $derived.by(() => {
    const term = q.trim();
    if (!term) {
      // No query → what you touched, what you do, where you go — in that
      // order. Navigation is last: the sidebar already owns it.
      const rows = [];
      for (const k of recentKeys) {
        if (rows.length >= RECENT_SHOWN) break;
        const r = rehydrate(k);
        if (r) rows.push({ ...r, key: 'r:' + r.key, recallKey: r.key, group: 'Recent' });
      }
      for (const a of ACTIONS) rows.push({ ...a, group: 'Actions' });
      for (const p of visiblePages) rows.push({ ...p, group: 'Go to' });
      return rows;
    }

    const answers = answerBlock(term) || [];
    const items = [];
    const plan = parseQuery(term);

    // Pages (Leads/Crew/Comms hidden for non-managers, /admin for non-admins)
    for (const p of visiblePages) {
      const s = labelScore(p.label, term, plan);
      if (s) items.push({ ...p, _score: s });
    }
    // Actions (role-aware already via ACTIONS derived)
    for (const a of ACTIONS) {
      const s = labelScore(a.label, term, plan);
      if (s) items.push({ ...a, _score: s });
    }

    // Everything that is a RECORD goes through the one index. The nine
    // hand-rolled per-collection scoring loops that used to live here each
    // knew about two or three fields and disagreed about weights; the engine
    // reads every searchable field on every record, ranks them on one ladder,
    // and hands back rows already sorted.
    const found = searchIndex(index, term, { limit: 30, parsed: plan });
    for (const h of found.hits) {
      const row = rowFor(h);
      if (!row) continue;
      // Quote the matched text back ONLY when it adds something the row does
      // not already say — a client matched on their address would otherwise
      // print that address twice, once as the hint and once as the reason.
      if (h.why) {
        const t = h.why.text.toLowerCase();
        const hint = String(row.hint || '').toLowerCase();
        if (t.length > 2 && !hint.includes(t)) row.why = h.why;
      }
      items.push(row);
    }

    // No matches on a real query → offer to CREATE, prefilled with the term.
    // Managers only (cleaners shouldn't mint clients/jobs from a typo). This
    // turns a dead end into an action: type a new name, press Enter, book it.
    const help = helpRows(term);
    if (items.length === 0 && answers.length === 0) {
      if (help.length) return help;
      if (!isManager) return [];
      return [
        { key: 'new:client', kind: 'action', label: `Create client “${term}”`, hint: 'Add to your book — name prefilled',
          onclick: () => window.dispatchEvent(new CustomEvent('quickadd:client', { detail: { name: term } })) },
        { key: 'new:job', kind: 'action', label: `New job for “${term}”`, hint: 'Opens the job form, client search prefilled',
          onclick: () => window.dispatchEvent(new CustomEvent('quickadd:job', { detail: { query: term } })) }
      ];
    }

    items.sort((a, b) => b._score - a._score);
    const ranked = items.slice(0, 30);
    // The answer block owns the top; ranked matches get one divider so it
    // reads as a second section rather than more of the same answer.
    if (answers.length && ranked.length) ranked[0] = { ...ranked[0], group: 'Matches' };
    return [...answers, ...ranked, ...help];
  });

  $effect(() => {
    // Clamp cursor as results shrink. Gated on `open` so a closed palette
    // doesn't subscribe to `results` (which re-derives on every store
    // snapshot even when the UI isn't rendered).
    if (!open) return;
    if (cursor >= results.length) cursor = Math.max(0, results.length - 1);
    // Action selection can't outlive the row it belonged to — if results
    // reshuffle under the cursor, fall back to the default open slot.
    if (actionCursor >= (results[cursor]?.actions?.length || 0)) actionCursor = -1;
  });

  // Keep the highlighted row on screen. Arrowing past the fold used to move
  // an invisible cursor — you pressed Enter on a row you couldn't see.
  $effect(() => {
    if (!open) return;
    const i = cursor;
    queueMicrotask(() => {
      listEl?.querySelectorAll('.cp-row')?.[i]?.scrollIntoView({ block: 'nearest' });
    });
  });

  // ─── Open / close ─────────────────────────────────────────────────────
  // One door for both entry points (Cmd+K and the `cmdk:open` event) so the
  // focus bookmark can't be taken on one path and missed on the other.
  function openPalette(seed = '') {
    restoreEl = (typeof document !== 'undefined' && document.activeElement
                 && document.activeElement !== document.body)
      ? document.activeElement : null;
    open = true;
    q = typeof seed === 'string' ? seed : '';
    cursor = 0;
    actionCursor = -1;
    queueMicrotask(() => inputEl?.focus());
  }

  function close() {
    open = false;
    q = '';
    cursor = 0;
    actionCursor = -1;
    const back = restoreEl;
    restoreEl = null;
    // Only if it is still in the document — the row that opened the palette
    // may have been re-rendered away underneath it. Returning focus BEFORE
    // any action runs is deliberate: if the action opens a Modal, that Modal
    // records document.activeElement as its own restore target, so closing
    // the sheet later lands the user back where they started. (Exactly what
    // ActionMenu.pick does, for exactly this reason.)
    if (back && typeof document !== 'undefined' && document.contains(back)) {
      try { back.focus({ preventScroll: true }); } catch (_) { back.focus?.(); }
    }
  }

  // ─── Dismissal stack ──────────────────────────────────────────────────
  // Joins the overlay kernel so Escape is consumed by the topmost layer and
  // no other. `lock: false` on purpose — the palette is not a sheet and must
  // not take the document scroll lock (Modal's census would then hold the
  // page frozen behind a dropdown-shaped layer). `onBack` opts into the
  // hardware-back contract: on a phone the palette IS the screen, so Back has
  // to dismiss it rather than walk off the page it was opened from. The
  // kernel stands down on its own whenever another owner (a drill, Comms)
  // already holds the current history entry.
  $effect(() => {
    if (!open) return;
    const layer = acquireSheet({ lock: false, onBack: close });
    layerToken = layer.token;
    return () => { layerToken = null; layer.release(); };
  });

  // ─── Exit ───
  // The palette used to drop its whole DOM in one frame: it arrived on a
  // 420ms spring and left instantly, which reads as a crash rather than a
  // dismissal. Same ghost every other layer uses — a clone of the live
  // overlay, appended to <body>, carrying .is-closing so the exit keyframes
  // below run on a node Svelte has already finished with. Reduced motion
  // stages no ghost at all, so that reader still gets the instant drop.
  let liveOverlay = $state(null);
  let wasOpen = false;
  let dropGhost = null;
  $effect.pre(() => {
    if (open) {
      wasOpen = true;
      // Re-opening while the previous ghost is still on screen: drop it, or
      // two palettes paint at once.
      if (dropGhost) { dropGhost(); dropGhost = null; }
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    dropGhost = spawnSheetGhost(liveOverlay);
  });
  function pick(it) {
    close();
    remember(it.recallKey || it.key);
    try { it.onclick?.(); }
    catch (e) {
      console.error('[palette]', e);
      toast.error("That command didn't run. Try it from the page instead.");
    }
  }

  function onKey(e) {
    // Global toggle. OPENING is always allowed — Cmd+K on top of an open drill
    // is the whole point of a palette. CLOSING is not: if another layer has
    // since stacked over the palette, this press belongs to that layer.
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      if (open && layerToken && !isTopSheet(layerToken)) return;
      e.preventDefault();
      if (open) close(); else openPalette('');
      return;
    }
    if (!open) return;
    // Topmost layer only. A null token means the registering effect has not
    // flushed yet, i.e. we are the newest layer — act rather than stall, or
    // an Escape landing in that window would be swallowed by nobody.
    if (layerToken && !isTopSheet(layerToken)) return;
    // stopPropagation, not stopImmediatePropagation: every other layer gates
    // on the same stack and will stand down on its own. Killing sibling
    // listeners outright would break that contract instead of honouring it.
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
      e.preventDefault();
      cursor = Math.min(results.length - 1, cursor + 1);
      actionCursor = -1;
    } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
      e.preventDefault();
      cursor = Math.max(0, cursor - 1);
      actionCursor = -1;
    } else if (e.key === 'Tab') {
      // Tab never leaves the palette — it cycles the highlighted row's
      // inline actions: default open → act 1 → act 2 → … → back to open.
      e.preventDefault();
      const acts = results[cursor]?.actions || [];
      if (!acts.length) { actionCursor = -1; return; }
      const n = acts.length + 1; // +1 = the default open slot
      const slot = (actionCursor + 1 + (e.shiftKey ? n - 1 : 1)) % n;
      actionCursor = slot - 1;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = results[cursor];
      if (!it) return;
      const act = actionCursor >= 0 ? (it.actions || [])[actionCursor] : null;
      if (act) fireAction(act, it);
      else pick(it);
    }
  }

  onMount(() => {
    window.addEventListener('keydown', onKey);
    // A caller can seed the query — "kb:open with the money question" is one
    // dispatch away for any surface that wants it.
    const onOpen = (e) => openPalette(typeof e?.detail?.query === 'string' ? e.detail.query : '');
    window.addEventListener('cmdk:open', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('cmdk:open', onOpen);
    };
  });

  // The placeholder teaches the query language — but only the queries this
  // viewer can actually run. The money and dispatch answers are manager-only,
  // so a cleaner is never told to type a word that returns nothing. It leads
  // with what changed: search now reaches addresses, notes and message text,
  // not just names.
  const placeholder = $derived(isManager
    ? 'Search names, streets, notes, texts — or ask: today · unpaid 30 · unassigned'
    : 'Search your clients, jobs and addresses — or ask: today');

  function kindIcon(kind) {
    return {
      page: 'home', action: 'plus', client: 'clients', job: 'jobs',
      invoice: 'invoices', lead: 'leads', thread: 'messages', campaign: 'send',
      quote: 'quote', message: 'messages'
    }[kind] || 'search';
  }
</script>

{#if open}
  <!-- data-ovl marks the three parts the overlay kernel's ghost samples on
       exit: the root it clones, the scrim it fades, the panel it lifts. The
       scrim is its own node rather than a background on the root so the two
       can leave on different curves — the panel outlasts the wash, which is
       what makes a dismissal read as a dismissal instead of a cut. -->
  <div
    bind:this={liveOverlay}
    class="cp-overlay"
    data-ovl="root"
    onclick={(e) => { if (e.target === e.currentTarget || e.target.dataset?.ovl === 'scrim') close(); }}
    role="presentation"
  >
    <div class="cp-scrim" data-ovl="scrim" aria-hidden="true"></div>
    <div class="cp" data-ovl="panel" role="dialog" aria-modal="true" aria-label="Command palette" tabindex="-1">
      <div class="cp-search">
        <Icon name="search" size={16} />
        <!-- A SEARCH FIELD, TYPED AS ONE. It was type="text" with every iOS
             text default on: the first letter of a client's name arrived
             capitalised, autocorrect rewrote "Vandermeer" into a word, and
             the keyboard's return key said "go" for a field that never
             submits. The house pattern (QuickAdds' client search) is all six
             attributes together; app.css strips the search decoration so
             type=search renders exactly as this did. -->
        <input
          bind:this={inputEl}
          bind:value={q}
          type="search"
          {placeholder}
          class="cp-input"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="search"
          aria-label="Search and actions"
          oninput={() => { cursor = 0; actionCursor = -1; }}
        />
        <kbd class="cp-esc">Esc</kbd>
        <button class="cp-cancel" type="button" onclick={close}>Cancel</button>
      </div>

      <div class="cp-results" data-ovl="body" bind:this={listEl}>
        {#if results.length === 0}
          <p class="cp-empty">No matches.</p>
        {/if}
        {#each results as r, i (r.key)}
          <!-- Hairline-ruled section label — renders once per contiguous
               group, so the answer block reads as an answer and the ranked
               matches read as a list. -->
          {#if r.group && (i === 0 || results[i - 1].group !== r.group)}
            <p class="cp-group">{r.group}</p>
          {/if}
          <div
            class="cp-row"
            class:active={i === cursor}
            onmouseenter={() => { if (cursor !== i) { cursor = i; actionCursor = -1; } }}
            role="presentation"
          >
            <button class="cp-hit" type="button" onclick={() => pick(r)}>
              <span class="cp-ic" data-kind={r.kind}><Icon name={r.icon || kindIcon(r.kind)} size={14} /></span>
              <span class="cp-main">
                <span class="cp-label">{r.label}</span>
                {#if r.hint}<span class="cp-hint">{r.hint}</span>{/if}
                <!-- WHY this row matched — the actual sentence off the record,
                     with the typed words marked. This is the whole point of
                     the gate-code case: the row that says "Karen Abernathy"
                     is useless, the row that shows you the line where she
                     gave you the code is the answer. Rendered as parts, never
                     as {@html}, so a customer's note can't inject markup. -->
                {#if r.why}
                  <span class="cp-why">
                    <span class="cp-why-k">{r.why.label}</span>
                    {#each r.why.parts as p, pi (pi)}<span class:hit={p.hit}>{p.t}</span>{/each}
                  </span>
                {/if}
              </span>
            </button>
            <!-- Brain actions. With a mouse, only the live row carries its
                 glyphs so the list stays quiet; on touch there IS no live
                 row, so every row that has actions shows them (see `touch`).
                 href actions (call/directions) are real anchors; run actions
                 (text/open client/copy link) are buttons. -->
            {#if (touch || i === cursor) && r.actions?.length}
              <span class="cp-acts">
                {#each (narrow && touch ? r.actions.slice(-2) : r.actions) as a, ai (a.key)}
                  {#if a.href}
                    <a
                      class="cp-act"
                      class:sel={i === cursor && ai === actionCursor}
                      href={a.href}
                      target={a.target || null}
                      rel={a.target === '_blank' ? 'noopener' : null}
                      title={a.title}
                      aria-label={a.title}
                      onclick={() => { remember(r.recallKey || r.key); close(); }}
                    ><Icon name={a.icon} size={14} /></a>
                  {:else}
                    <button
                      class="cp-act"
                      class:sel={i === cursor && ai === actionCursor}
                      type="button"
                      title={a.title}
                      aria-label={a.title}
                      onclick={() => fireAction(a, r)}
                    ><Icon name={a.icon} size={14} /></button>
                  {/if}
                {/each}
              </span>
            {/if}
          </div>
        {/each}
      </div>

      <footer class="cp-foot">
        <span><kbd>↑↓</kbd> navigate</span>
        <span><kbd>Tab</kbd> actions</span>
        <span><kbd>Enter</kbd> open</span>
        <span><kbd>Esc</kbd> close</span>
        <span class="spacer"></span>
        <span class="cp-tip"><kbd>{MOD_KEY}</kbd><kbd>K</kbd> toggle</span>
      </footer>
    </div>
  </div>
{/if}

<style>
  .cp-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-command);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 12vh var(--s-4) var(--s-4);
  }
  /* Plain rgba scrim, same value as the Modal kernel's (Modal .scrim).
     The 16px backdrop-filter that used to sit here re-blurred the entire
     app every frame of the open animation — the exact jank Modal removed
     from its own scrim for the same reason. One scrim treatment, app-wide.
     Its own node, behind the panel, so the two leave on their own curves. */
  .cp-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7,7,10,0.72);
    animation: cpFade var(--d-norm) var(--ease-out);
  }
  .cp {
    position: relative;
    width: 100%;
    max-width: 720px;
    /* CARBON: flat panel + hairline; overlays keep a real drop shadow. */
    background: var(--panel-fill);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-xl);
    box-shadow: 0 32px 80px rgba(15, 23, 42, 0.12);
    overflow: hidden;
    /* STILLNESS. It arrived on a 420ms spring that overshot past full size
       and settled back — a bounce on a field you are about to type into.
       One house duration, one house curve, and the travel alone says where
       it came from. */
    animation: cpIn var(--d-norm) var(--ease-out);
    display: flex;
    flex-direction: column;
    max-height: 70vh;
  }
  @keyframes cpFade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes cpIn {
    from { opacity: 0; transform: translateY(-8px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  /* Exit. .is-closing lives on the ghost clone the kernel appends to <body>,
     so these run after Svelte has already removed the real overlay. The
     panel outlasts the wash by a frame or two — the same relationship every
     sheet in the app leaves on. */
  .cp-overlay:global(.is-closing) .cp-scrim {
    animation: cpScrimOut 160ms var(--ease-out) both;
  }
  .cp-overlay:global(.is-closing) .cp {
    animation: cpOut 140ms var(--ease-out) both;
  }
  @keyframes cpScrimOut { from { opacity: 1; } to { opacity: 0; } }
  @keyframes cpOut {
    from { opacity: 1; transform: translateY(0); }
    to   { opacity: 0; transform: translateY(-6px); }
  }

  .cp-search {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-5);
    border-bottom: 1px solid var(--line);
  }
  .cp-input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-md);
    padding: 6px 0;
    text-overflow: ellipsis;
  }
  .cp-input::placeholder { color: var(--ink-3); }
  .cp-cancel {
    display: none;
    appearance: none;
    align-items: center;
    flex: none;
    min-height: 44px;
    padding: 0 var(--s-2);
    background: transparent;
    border: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--t-base);
    font-weight: 500;
    cursor: pointer;
  }
  .cp-cancel:active { opacity: 0.6; }
  /* type="search" earns the right keyboard, but WebKit also draws a native
     grey clear glyph inside the field the moment it has a value — a control
     from another design system, landing right beside the Esc chip. app.css
     strips ::-webkit-search-decoration globally but not this one; the app's
     other search field (.cmd-search) strips it the same way. */
  .cp-input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
  .cp-esc {
    font-family: var(--font-mono);
    font-size: var(--t-xs);
    background: rgba(15, 23, 42, 0.096);
    padding: 2px 7px;
    border-radius: 4px;
    color: var(--ink-2);
    border: 1px solid var(--line);
  }

  .cp-results {
    flex: 1;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-y: contain;
    padding: var(--s-2);
  }
  .cp-empty { color: var(--ink-3); font-style: italic; text-align: center; padding: var(--s-7); }

  /* Section label — an open hairline rule, not a card header. Carries the
     answer's own count/total ("Unpaid over 30 days · 7 · $4,210"), which is
     the actual reply to the question that was typed. */
  .cp-group {
    margin: var(--s-3) 0 2px;
    padding: var(--s-3) 14px 0;
    border-top: 1px solid var(--line);
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cp-results > .cp-group:first-child {
    margin-top: 0;
    padding-top: 6px;
    border-top: none;
  }

  /* Row = flex shell (highlight + action rail); the main hit is its own
     button so the inline action anchors/buttons never nest inside it. */
  .cp-row {
    display: flex;
    align-items: center;
    border-radius: var(--r-md);
    transition: background var(--d-fast) var(--ease-out);
  }
  .cp-row.active, .cp-row:hover { background: var(--accent-fill); }
  .cp-hit {
    appearance: none;
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    color: var(--ink-1);
    text-align: left;
    cursor: pointer;
    padding: 10px 14px;
    border-radius: var(--r-md);
    display: grid;
    grid-template-columns: 24px 1fr;
    gap: var(--s-3);
    align-items: center;
    font: inherit;
  }
  .cp-row.active .cp-hit, .cp-row:hover .cp-hit { color: var(--ink-0); }

  /* Brain action glyphs — quiet 44px targets on the live row only. The
     negative vertical margin keeps hit area without inflating row height.
     Selection (Tab) reads as white-alpha fill + hairline, never a second
     accent — the row already owns the cobalt. */
  .cp-acts {
    flex: none;
    display: flex;
    align-items: center;
    gap: 2px;
    padding-right: 8px;
  }
  .cp-act {
    appearance: none;
    width: 44px;
    height: 44px;
    margin: -4px 0;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-2);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .cp-act:hover, .cp-act.sel { background: rgba(15, 23, 42, 0.12); color: var(--ink-0); }
  .cp-act.sel { box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.192); }

  .cp-ic {
    width: 24px; height: 24px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-2);
    background: rgba(15, 23, 42, 0.06);
  }
  /* Every tile is neutral ink; the glyph says what the row is. Actions used
     to be a column of identical cobalt "+" tiles — ten rows that looked the
     same until you read them. Each action now carries its own glyph. */

  .cp-main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .cp-label { font-weight: 600; font-size: var(--t-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cp-hint  { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cp-row.active .cp-hint, .cp-row:hover .cp-hint { color: var(--ink-2); }

  /* The matched-text line. One truncation rail like every other line here —
     it never wraps, it ellipses. The marked words carry the ONE accent as
     text colour only: no fill, no glow, no second hue. */
  .cp-why {
    display: block;
    margin-top: 1px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cp-why-k {
    color: var(--ink-4);
    font-size: var(--t-xs);
    font-weight: 500;
  }
  .cp-why-k::after {
    content: '·';
    margin: 0 5px;
    color: var(--ink-4);
  }
  .cp-why .hit { color: var(--cwc-cobalt-2); font-weight: 600; }
  .cp-row.active .cp-why, .cp-row:hover .cp-why { color: var(--ink-2); }

  .cp-foot {
    padding: 8px var(--s-5);
    border-top: 1px solid var(--line);
    display: flex;
    gap: var(--s-4);
    align-items: center;
    font-size: var(--t-xs);
    color: var(--ink-3);
    background: rgba(15, 23, 42, 0.024);
  }
  .cp-foot kbd {
    font-family: var(--font-mono);
    font-size: var(--t-xs);
    background: rgba(15, 23, 42, 0.072);
    padding: 1px 5px;
    border-radius: 3px;
    color: var(--ink-1);
    border: 1px solid var(--line);
  }
  .cp-foot .spacer { flex: 1; }
  .cp-tip { display: flex; gap: 2px; align-items: center; }

  /* ─── Mobile — top-anchored sheet ───
     12vh of top padding + 70vh height assumed a desktop viewport; with the
     iOS keyboard up that left a sliver of results. Anchor near the top,
     cap height so results stay above the keyboard, and drop the
     keyboard-shortcut chrome (no keys to hint at on touch). */
  /* Landscape lives BETWEEN the two system breakpoints — a notched phone held
     sideways is 812-932px wide, so it never reaches the 720 sheet block above
     while carrying the LARGEST side insets it will ever have. The overlay is
     inset:0 full-bleed, so it pads on all four edges at the chrome breakpoint;
     the sheet block below re-states all four rather than letting a shorthand
     wipe them. */
  @media (max-width: 960px) {
    .cp-overlay {
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-4) + env(safe-area-inset-right, 0px));
      padding-bottom: calc(var(--s-4) + env(safe-area-inset-bottom, 0px));
    }
  }
  @media (max-width: 720px) {
    /* ON A PHONE THE SEARCH IS THE SCREEN. A 60dvh card floating over the
       page with 8px of it showing round the edges was the desktop palette
       shrunk to fit; the phone's own search (Mail, Settings, the App Store)
       takes the whole screen — field at the top, Cancel beside it, results
       underneath — and gives it back when you are done. */
    .cp-overlay { padding: 0; align-items: stretch; }
    .cp {
      max-width: none;
      max-height: none;
      height: 100dvh;
      border-radius: 0;
      border: none;
      box-shadow: none;
      animation: cpFade var(--d-fast) var(--ease-out);
    }
    .cp-search {
      padding: calc(var(--s-2) + env(safe-area-inset-top, 0px)) var(--s-3) var(--s-2) var(--s-4);
    }
    .cp-cancel { display: inline-flex; }
    .cp-results { padding-bottom: calc(var(--s-6) + env(safe-area-inset-bottom, 0px)); }
    /* 16px floor — anything smaller makes iOS Safari zoom the page on focus. */
    .cp-input { font-size: var(--t-md); }
    .cp-esc { display: none; }
    .cp-foot { display: none; }
    /* Rows without a hint line were ~37px tall — under thumb size. */
    .cp-row { min-height: 48px; }
    .cp-hit { padding: 8px 12px; }
    .cp-acts { padding-right: 4px; }
    .cp-group { padding-left: 12px; padding-right: 12px; }
  }
</style>
