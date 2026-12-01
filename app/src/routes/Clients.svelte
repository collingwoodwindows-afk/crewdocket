<script>
  import { onMount } from 'svelte';
  import { jobNoun, jobNounWithArticle } from '../lib/trades.js';
  import { store, canManage } from '../lib/store.svelte.js';
  import { mapsUrl, directionsUrl } from '../lib/maps.js';
  import ActionMenu from '../lib/ActionMenu.svelte';
  import { navigate, route } from '../lib/router.svelte.js';
  import { money, daysSince, invoiceDue, colorFor, initials, todayISO, quoteValue } from '../lib/format.js';
  import { isInvoicePaid, isJobDone, isJobPaid, avgGapDays, isClientOverdue } from '../lib/pay.js';
  import Icon from '../lib/Icon.svelte';
  import { toast } from '../lib/toast.svelte.js';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  import QuickContacts from '../lib/QuickContacts.svelte';
  // `drills` is read, not only written: the row whose drill is open stays
  // marked (see `.is-open` in the stylesheet). `openClient` coerces with
  // Number(), so every match below coerces the same way — a looser compare
  // would mark the wrong card the day an id arrives as a string.
  // `lastOpened` is the same table one step later in time: the row whose
  // drill you just CLOSED. See its contract in drills.svelte.js — it survives
  // the close on purpose, and it is what puts your eye back on the record
  // after the router has put the scroll back and viewMemory has put the
  // filters back.
  import { drills, lastOpened, openClient } from '../lib/drills.svelte.js';
  import { phoneMatches, normalizePhone } from '../lib/comms.svelte.js';
  import { rowSwipe, longPress } from '../lib/comms/ui.js';
  import { searchRecords } from '../lib/search.js';
  // todayISO is NOT imported from here: format.js already supplies it above
  // and recurring.js's copy is the same ISO-local day. One rule, one place.
  import { seriesStatus, freqLabel, annualValue, effectiveSeries } from '../lib/recurring.js';
  import { recall, rememberAll } from '../lib/viewMemory.js';
  import ClientImport from '../lib/ClientImport.svelte';
  // Bring the list you already have (a spreadsheet, Jobber, Housecall Pro…).
  // #/clients?import=1 (the getting-started guide) opens it straight away.
  let importOpen = $state(false);
  // The link is consumed once: left in the address, the sheet re-opened —
  // empty — the moment an import finished and the list re-rendered.
  $effect(() => {
    if (route.query?.import !== '1') return;
    importOpen = true;
    try { history.replaceState(history.state, '', location.pathname + location.search + '#/clients'); } catch {}
    const { import: _consumed, ...rest } = route.query || {};
    route.query = rest;
  });

  // ─── Row swipe (touch) ─── see the shell note in the stylesheet. Book
  // opens the new-job form with this client filled in — it writes nothing
  // until Save — and a full left drag only closes, so no gesture dials.
  let swipeOn = $state(false);

  // ─── Hold a row for its menu (touch) ─── same gesture as the Jobs list.
  // The swipe trays carry Book / Call / Text / Map; the menu carries the
  // same in words plus Directions and Copy address, for the thumb that
  // would rather hold than flick.
  let ctxClient = $state(null);
  let ctxMenu = $state(null);
  const ctxItems = $derived.by(() => {
    const c = ctxClient;
    if (!c) return [];
    const who = c.name || 'the client';
    const e164 = normalizePhone(c.phone || '');
    const addr = String(c.address || '').trim();
    const out = [{ key: 'open', label: 'Open client', icon: 'external', onclick: () => openClient(c.id) }];
    if (canManage()) out.push({ key: 'book', label: 'Book ' + jobNounWithArticle(), icon: 'calendar', onclick: () => bookFor(c) });
    if (e164) {
      out.push({ key: 'call', label: 'Call ' + who, icon: 'phone', onclick: () => { location.href = 'tel:' + e164; } });
      out.push({ key: 'text', label: 'Text ' + who, icon: 'messages', onclick: () => { location.href = 'sms:' + e164; } });
    }
    if (addr) {
      out.push({ key: 'dir', label: 'Directions', icon: 'map-pin', onclick: () => window.open(directionsUrl(addr), '_blank', 'noopener') });
      out.push({ key: 'copy', label: 'Copy address', icon: 'copy', onclick: async () => {
        try { await navigator.clipboard.writeText(addr); toast.success('Address copied'); }
        catch (_) { toast.error('Could not copy'); }
      } });
    }
    return out;
  });
  function holdRow(c) { ctxClient = c; ctxMenu?.show(); }
  $effect(() => {
    let mq = null;
    const onChange = (e) => { swipeOn = e.matches; };
    try {
      mq = window.matchMedia('(hover: none)');
      swipeOn = mq.matches;
      mq.addEventListener('change', onChange);
    } catch (_) {}
    return () => { try { mq?.removeEventListener('change', onChange); } catch (_) {} };
  });
  function bookFor(c) {
    window.dispatchEvent(new CustomEvent('quickadd:job', { detail: { clientId: c.id } }));
  }

  // ── ROLE GUARD ────────────────────────────────────────────────────────
  // /clients IS the customer book: every name, address, phone, email and
  // the money each one owes. It had NO guard — a cleaner who reached the
  // route (⌘K shipped them a row, and NotFound's "did you mean" listed it)
  // read the whole book. The house pattern is Contractors.svelte:49 and
  // Crew.svelte:15: decide on mount, bounce to the page that IS theirs.
  // Cleaners get /dashboard, which is already scoped to their own work.
  // Nothing else on this page changes — a manager never sees this fire.
  onMount(() => {
    if (!canManage()) navigate('/dashboard');
  });

  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // The book is the longest list in the app, so losing your place here costs
  // the most. Search, sort and the focus lens all survive a round trip; see
  // lib/viewMemory.js. `activeTag` is remembered too, further down, where it
  // is declared.
  let q = $state(recall('clients', 'q', ''));
  let sortKey = $state(recall('clients', 'sortKey', 'name')); // name | revenue | recent | unpaid | attention
  // Focus — the one control that turns the book into a worklist.
  // null = everyone | 'attention' | 'rebook' | 'owed' | 'quote'
  let focus = $state(recall('clients', 'focus', null));

  // initials/colorFor are shared helpers from format.js (pro avatar palette)

  // daysSince now imported from format.js — returns Infinity for missing
  // history (test Number.isFinite for the "no history" sentinel).
  //
  // Recency is judged against THEIR OWN rhythm when we know it. A commercial
  // client on a 30-day cycle is late at 45 days; an annual residential client
  // is perfectly current at 45. The old fixed 30/90 ladder painted most of an
  // annual-service book red, which made the colour mean nothing. The fallback
  // ladder (no observed cadence) now uses the same ~annual horizon the rebook
  // radar does, so the two agree.
  function recencyTone(days, cadence = null) {
    if (!Number.isFinite(days)) return 'gray';
    if (days < 0) return 'green';                       // a future booking
    if (cadence) {
      if (days <= cadence * 0.9)  return 'green';
      if (days <= cadence * 1.25) return 'amber';
      return 'red';
    }
    if (days <= 180) return 'green';
    if (days <= 330) return 'amber';
    return 'red';
  }
  function recencyLabel(days) {
    if (!Number.isFinite(days)) return 'No history';
    if (days === 0) return 'Today';
    // In words, like the rest of the app: "5 days ago", "3 weeks ago".
    const n = (v, u) => v + ' ' + u + (v === 1 ? '' : 's');
    if (days < 0) return 'in ' + n(-days, 'day');
    if (days === 1) return 'Yesterday';
    if (days < 14) return n(days, 'day') + ' ago';
    if (days < 60) return n(Math.round(days / 7), 'week') + ' ago';
    if (days < 730) return n(Math.round(days / 30), 'month') + ' ago';
    return n(Math.round(days / 365), 'year') + ' ago';
  }

  // ─── Standing plans ───
  // A subscription is the most valuable fact about a client and the book was
  // the one surface that never said it: store.recurringSeries was read by the
  // drill and the dashboard and by nothing on this list. One active plan per
  // client (the newest wins if a book somehow carries two).
  const planByClient = $derived.by(() => {
    const m = new Map();
    for (const s of (store.recurringSeries || [])) {
      if (!s?.active || s.clientId == null) continue;
      m.set(s.clientId, s);
    }
    return m;
  });

  // Annotated clients with derived stats + VIP rank. $derived.by so the
  // result is cached — earlier function-value pattern (`enriched()`) made
  // every downstream consumer re-run this full loop on each read.
  const enriched = $derived.by(() => {
    const today = todayISO();
    // Every client id that has real work against it — a job, an invoice, or a
    // quote. Used below to decide which legacy `type: 'lead'` records are
    // actually relationships and which are still just enquiries.
    const withRecords = new Set();
    const byClient = new Map();
    for (const j of store.jobs) {
      if (j.clientId != null) withRecords.add(j.clientId);
      if (!byClient.has(j.clientId)) byClient.set(j.clientId, { revenue: 0, booked: 0, jobs: 0, lastDate: null, doneDates: [], lastDone: null, upcoming: 0 });
      const e = byClient.get(j.clientId);
      // Revenue is what the client sheet calls it (clientLedger: done AND
      // paid). Counting every booking made a brand-new client with one job
      // on Friday read as "$320 lifetime", and a VIP. Work not done yet is
      // its own figure, shown as "booked"; done-but-unpaid is the owed column.
      if (isJobDone(j) && isJobPaid(j)) e.revenue += Number(j.total) || 0;
      else if (!isJobDone(j)) e.booked += Number(j.total) || 0;
      e.jobs    += 1;
      if (!e.lastDate || (j.date && j.date > e.lastDate)) e.lastDate = j.date;
      // Cadence is measured on COMPLETED work only — a future booking is not
      // evidence of rhythm — while `lastDate` above keeps its old meaning
      // (most recent job of any kind) for the "recent" sort.
      if (isJobDone(j)) {
        if (j.date) {
          // Done means it happened by today: a job finished ahead of its
          // booked day read as "last visit in 2d".
          const doneDay = j.date > today ? today : j.date;
          e.doneDates.push(doneDay);
          if (!e.lastDone || doneDay > e.lastDone) e.lastDone = doneDay;
        }
      } else if (j.date && j.date >= today) {
        e.upcoming += 1;
      }
    }
    // Proposals still waiting on an answer — a quote going cold is a reason
    // to open a client today, and the value is already sitting in the store.
    const openQuoteByClient = new Map();
    for (const qt of store.quotes) {
      if (qt.clientId != null) withRecords.add(qt.clientId);
      const s = String(qt.status || 'draft').toLowerCase();
      if (s === 'declined' || s === 'lost' || s === 'expired' || s === 'accepted' || s === 'won') continue;
      const e = openQuoteByClient.get(qt.clientId) || { n: 0, value: 0 };
      e.n += 1;
      // format.quoteValue: override → stamped grand → computed from the lines.
      // The hand-rolled chain this replaces read $0 for a quote with no
      // stamped grand, so the client's open-quote chip under-reported.
      e.value += quoteValue(qt);
      openQuoteByClient.set(qt.clientId, e);
    }
    // Outstanding per client — uses invoiceDue (HST-included grand) so the
    // "$X owed" chip + the Outstanding KPI tie out to the Invoices page.
    // Previously read inv.total (pre-HST), under-reporting by 13%.
    const unpaidByClient = new Map();
    for (const i of store.invoices) {
      if (i.clientId != null) withRecords.add(i.clientId);
      if (isInvoicePaid(i)) continue;
      unpaidByClient.set(i.clientId, (unpaidByClient.get(i.clientId) || 0) + invoiceDue(i));
    }
    // ─── What counts as a relationship ───
    // Legacy records carry `type: 'lead'` — enquiries that live on the
    // pipeline board, not in the book. Dashboard, the chase queue, the
    // assistant and InvoiceDrill all skip them already; this page was the
    // last surface still counting an unanswered enquiry as a "relationship",
    // which listed the same person twice in two different products. They only
    // drop out while they are still nothing but a lead: the moment one has a
    // job, an invoice or a quote against it, it is a client in all but the
    // field name and it stays in the book.
    const book = store.clients.filter(c => c?.type !== 'lead' || withRecords.has(c.id));
    // VIP threshold — top 10% by revenue across clients with ANY job history.
    // Window cleaning is mostly 1x/year service, so the previous "3+ jobs"
    // gate was too strict for the current customer base (only 1 client met
    // it). Anyone with a job AND revenue is eligible; the top 10% by
    // revenue lights up as VIP. Minimum 1 VIP shown if any qualify.
    // Threshold reads straight off the byClient map so the rows below get
    // built in ONE map pass (was: two full spread passes per recompute).
    const revenues = [];
    for (const c of book) {
      const e = byClient.get(c.id);
      if (e && e.jobs >= 1 && e.revenue > 0) revenues.push(e.revenue);
    }
    revenues.sort((a, b) => b - a);
    const vipN = Math.max(1, Math.ceil(revenues.length * 0.10));
    const vipThreshold = revenues[vipN - 1] ?? Infinity;
    return book.map(c => {
      const e = byClient.get(c.id);
      const revenue = e?.revenue || 0;
      const jobs = e?.jobs || 0;
      const unpaid = unpaidByClient.get(c.id) || 0;
      const oq = openQuoteByClient.get(c.id) || null;
      const plan = planByClient.get(c.id) || null;

      // ─── Due to rebook ───
      // The SAME rule the client drill and the dashboard radar use: a manual
      // cadence beats the observed average, and `isClientOverdue` (pay.js)
      // owns the 1.25× multiplier + 14-day floor so all three surfaces agree.
      // Clients with only one clean have no observable rhythm, so they fall
      // back to the ~11-month annual horizon this page has always used.
      const cadence = Number(c.cadence) || avgGapDays(e?.doneDates || []) || null;
      const dRaw = e?.lastDone ? daysSince(e.lastDone) : null;
      const sinceDone = Number.isFinite(dRaw) ? dRaw : null;
      const nothingBooked = (e?.upcoming || 0) === 0;
      const overdue = nothingBooked && sinceDone != null && (
        cadence ? isClientOverdue(sinceDone, cadence) : sinceDone > 330
      );
      const overdueBy = overdue && cadence ? Math.max(0, sinceDone - cadence) : 0;

      // ─── The dropped conversion ───
      // A client with no work on file at all who came in through the pipeline:
      // the deal was won, the lead was converted, and then nobody ever put a
      // date on it. It is invisible everywhere else in the app — the lead is
      // archived as "booked" on the pipeline board and the client sits inert
      // in the book — so it is the quietest and most expensive leak there is.
      const wonFromLead = c._convertedFromLead != null || !!c._convertedAt || !!c._leadCapturedAt;
      const droppedConversion = jobs === 0 && wonFromLead;

      // One line of "why you'd open this today", and a rank that floats the
      // most valuable version of each signal to the top. Money and lapsed
      // regulars score alike; lifetime value only breaks the tie.
      let reason = null;
      if (overdue) {
        reason = { tone: overdueBy > (cadence || 330) ? 'red' : 'amber',
                   text: 'Due to rebook' + (overdueBy > 0 ? ' · ' + overdueLabel(overdueBy) + ' over' : '') };
      } else if (unpaid > 0) {
        reason = { tone: 'gold', text: money(unpaid) + ' owed' };
      } else if (droppedConversion) {
        reason = { tone: 'red', text: 'Converted · never booked' };
      } else if (oq) {
        reason = { tone: 'cobalt', text: oq.n === 1 ? 'Quote waiting' : oq.n + ' quotes waiting' };
      } else if (plan) {
        // A plan that has come due is a reason to open the card today; a plan
        // that is simply running is the standing fact worth naming. Either way
        // it never outranks money owed or a lapsed rhythm above it.
        // As the calendar has it: a visit booked by hand counts.
        const ps = seriesStatus(effectiveSeries(plan, store.jobs || []), 14, today);
        reason = (ps.key === 'overdue' || ps.key === 'due')
          ? { tone: 'amber', text: 'Plan due · ' + freqLabel(plan.frequency) }
          : { tone: 'gray', text: freqLabel(plan.frequency) + ' plan · ' + money(annualValue(plan)) + '/yr' };
      }
      const attention =
        (overdue ? 100 : 0) +
        (unpaid > 0 ? 80 : 0) +
        (droppedConversion ? 60 : 0) +
        (oq ? 40 : 0) +
        Math.min(revenue / 1000, 20);

      return {
        ...c,
        _revenue: revenue,
        _booked:  e?.booked || 0,
        _jobs:    jobs,
        // "Last clean" is the last COMPLETED job. It read lastDate — the most
        // recent job of any kind — so a client with a booking next month showed
        // a last clean in the future (and a recency dot to match). The
        // any-kind date survives as _recent, which is what the Recent sort
        // has always meant.
        _last:    e?.lastDone || null,
        _recent:  e?.lastDate || null,
        _unpaid:  unpaid,
        _vip:     jobs >= 1 && revenue > 0 && revenue >= vipThreshold,
        _cadence:   cadence,
        _sinceDone: sinceDone,
        _overdue:   overdue,
        _overdueBy: overdueBy,
        _openQuotes: oq?.n || 0,
        _dropped:   droppedConversion,
        _plan:      plan,
        _reason:    reason,
        _attention: attention
      };
    });
  });

  // Days-over rendered the way an owner says it out loud.
  function overdueLabel(d) {
    const n = (v, u) => v + ' ' + u + (v === 1 ? '' : 's');
    if (d < 14) return n(d, 'day');
    if (d < 70) return n(Math.round(d / 7), 'week');
    return n(Math.round(d / 30), 'month');
  }

  // How many clients carry each signal, across the WHOLE book — the chip
  // counts must not move when the list is filtered or searched.
  const signalCounts = $derived.by(() => {
    let attention = 0, rebook = 0, owed = 0, quote = 0, dropped = 0, plan = 0;
    for (const c of enriched) {
      if (c._overdue) rebook++;
      if (c._unpaid > 0) owed++;
      if (c._openQuotes > 0) quote++;
      if (c._dropped) dropped++;
      if (c._plan) plan++;
      if (c._overdue || c._unpaid > 0 || c._openQuotes > 0 || c._dropped) attention++;
    }
    // A standing plan is a fact about the relationship, not a problem with it:
    // it earns its own lens but never counts toward "needs attention".
    return { attention, rebook, owed, quote, dropped, plan };
  });
  const focusOptions = $derived([
    { key: 'attention', label: 'Needs attention', n: signalCounts.attention },
    { key: 'rebook',    label: 'Due to rebook',   n: signalCounts.rebook },
    { key: 'owed',      label: 'Owes money',      n: signalCounts.owed },
    { key: 'plan',      label: 'On a plan',       n: signalCounts.plan },
    { key: 'unbooked',  label: 'Never booked',    n: signalCounts.dropped },
    { key: 'quote',     label: 'Quote waiting',   n: signalCounts.quote }
  ].filter(o => o.n > 0));

  // Tag universe across the book + the active tag filter.
  let activeTag = $state(recall('clients', 'activeTag', null));
  // One effect for the whole page's view state — declared here because
  // activeTag is the last of the four to exist.
  //
  // A remembered lens CAN outlive its population: come back after settling
  // the last unpaid invoice and `focus = 'owed'` matches nobody, and the
  // chip for it is gone from focusOptions (which filters n > 0). That is not
  // a strand, and it was checked rather than assumed — the always-present
  // "Everyone" / "All" chips (:486, :504) clear it, and the empty state
  // itself offers "Show everyone" / "Clear filter" for exactly this case
  // (:647-651). The user is never left holding a filter with no way out.
  $effect(() => { rememberAll('clients', { q, sortKey, focus, activeTag }); });
  const allTags = $derived.by(() => {
    const counts = new Map();
    // Counted over the book, not the raw collection, so a tag's number always
    // matches how many rows it can actually reveal.
    for (const c of enriched) {
      for (const t of (Array.isArray(c.tags) ? c.tags : [])) {
        counts.set(t, (counts.get(t) || 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, n]) => ({ tag, n }));
  });

  // Brand-new workspace, not a book filtered to nothing — see
  // EmptyState.isDayOne. One test, shared, so eight routes cannot drift.
  const dayOne = $derived(isDayOne(store));

  // ONE SEARCH LAW. This page used to hand-roll five `.includes()` tests, so
  // the same word reached a different set of customers here than it did in the
  // command palette — no tiers, no plural fallback, no typo rescue, no month
  // or amount words. searchRecords runs the real index over the WHOLE book and
  // returns a membership set, so the page's own sort still decides the order.
  //
  // Keyed off `enriched` (stable between store changes) rather than the
  // already-narrowed array, so the index is built once per data change and
  // reused for the whole typing burst instead of once per keystroke.
  const searchHits = $derived.by(() => {
    const term = q.trim();
    if (!term) return null;
    return new Set(searchRecords('client', enriched, term));
  });

  const filtered = $derived.by(() => {
    const term = q.trim().toLowerCase();
    let arr = enriched;
    if (focus === 'attention') arr = arr.filter(c => c._overdue || c._unpaid > 0 || c._openQuotes > 0 || c._dropped);
    else if (focus === 'rebook')   arr = arr.filter(c => c._overdue);
    else if (focus === 'owed')     arr = arr.filter(c => c._unpaid > 0);
    else if (focus === 'unbooked') arr = arr.filter(c => c._dropped);
    else if (focus === 'quote')    arr = arr.filter(c => c._openQuotes > 0);
    else if (focus === 'plan')     arr = arr.filter(c => !!c._plan);
    if (activeTag) {
      arr = arr.filter(c => (Array.isArray(c.tags) ? c.tags : []).some(t => t === activeTag));
    }
    // phoneMatches stays as an OR: it is the app's one exact-digits law, and a
    // partial number typed with dashes must keep landing on the nose.
    if (term && searchHits) {
      arr = arr.filter(c => searchHits.has(c) || phoneMatches(c.phone, term));
    }
    arr = arr.slice();
    if (sortKey === 'name')    arr.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    if (sortKey === 'revenue') arr.sort((a, b) => b._revenue - a._revenue);
    if (sortKey === 'recent')  arr.sort((a, b) => (b._recent || '').localeCompare(a._recent || ''));
    if (sortKey === 'unpaid')  arr.sort((a, b) => b._unpaid - a._unpaid);
    // Attention ranks by signal weight, then by how far past due, then by
    // lifetime value — the most valuable lapsed regular lands at the top.
    if (sortKey === 'attention') arr.sort((a, b) =>
      (b._attention - a._attention) ||
      (b._overdueBy - a._overdueBy) ||
      (b._revenue - a._revenue));
    return arr;
  });

  // The book's own size — the number the page describes itself with. Not
  // `store.clients.length`: that still counts open enquiries which live on
  // the pipeline board, and a header that claims 142 relationships over a
  // list of 118 rows is a header nobody trusts again.
  const bookCount    = $derived(enriched.length);
  const totalRevenue = $derived(filtered.reduce((s, c) => s + c._revenue, 0));
  const totalUnpaid  = $derived(filtered.reduce((s, c) => s + c._unpaid,  0));
  const vipCount     = $derived(filtered.filter(c => c._vip).length);
  // Rebook radar — clients past THEIR OWN rhythm with nothing on the books.
  // The `_overdue` flag is computed once in `enriched` off the shared pay.js
  // rule, so this KPI, the radar strip, the row chips and the client drill's
  // "Overdue" pill can never disagree.
  const overdueCount = $derived(filtered.filter(c => c._overdue).length);

  // ─── Presentational derives (display-only, no logic change) ──────────────
  // These feed the command-header Metrics, the hero relationship rail, and
  // the rebook radar strip. They read the same store data the logic above
  // does and never alter how anything is computed, filtered, or written.

  // (The month-over-month chip and the twelve buckets behind it went
  // 2026-10-19: a monthly delta beside a lifetime figure.)

  // Hero relationship rail — the top revenue clients, surfaced as calm
  // cards: avatar, VIP marker, lifetime revenue, and the relationship facts
  // (last clean + visit rhythm). Display-only: derived from `enriched`,
  // sorted by revenue. Tapping a card opens that client (same openClient
  // call the table rows use).
  // Only once the book is long enough that its best clients aren't already
  // on screen in the list below — with a handful, it just shows them twice.
  const topClients = $derived.by(() =>
    enriched.length <= 6 ? [] : enriched
      .filter(c => c._revenue > 0)
      .slice()
      .sort((a, b) => b._revenue - a._revenue)
      .slice(0, 3)
  );

  // Rebook radar strip — the clients behind the "Rebook radar" KPI, listed so
  // Sam can act. Same `_overdue` signal as the KPI, ordered by lifetime value
  // so the most valuable lapsed relationships surface first.
  // Display-only — opening a chip routes through the existing openClient.
  const rebookList = $derived.by(() =>
    filtered
      .filter(c => c._overdue)
      .slice()
      .sort((a, b) => b._revenue - a._revenue)
      .slice(0, 6)
  );
  // What the lapsed set is worth in past business — the reason to act on it.
  const rebookValue = $derived(filtered.filter(c => c._overdue).reduce((s, c) => s + c._revenue, 0));

  // ─── Presentational-only Atlas shaping ───────────────────────────────────
  // Display strings/flags for the command-header Metrics + list. None of
  // these change a computed value — they format existing derives so the bento
  // cells read as clean headline numbers.
  const sortOptions = [
    { value: 'name',      label: 'A → Z' },
    { value: 'revenue',   label: 'Top revenue' },
    { value: 'recent',    label: 'Recent' },
    { value: 'unpaid',    label: 'Unpaid' },
    { value: 'attention', label: 'Attention' }
  ];

  // Picking a focus is a request to work the list, so it also switches the
  // ordering to Attention. Visible, not magic — the sort button lights up.
  function setFocus(key) {
    focus = focus === key ? null : key;
    if (focus) sortKey = 'attention';
  }

  const callList = $derived(
    enriched.filter((c) => c._reason && c._attention >= 40)
      .slice().sort((a, b) => (b._attention - a._attention) || (b._revenue - a._revenue))
      .slice(0, 6)
  );
</script>

<div class="v2 rise">
  <header class="hero">
    <div>
      <p class="eyebrow"><Icon name="clients" size={14} />Clients · your book</p>
      <h1>{bookCount} {bookCount === 1 ? 'client' : 'clients'}.<br /><span class="m">{signalCounts.attention ? `${signalCounts.attention} worth a call today` : 'Everyone is looked after'}</span></h1>
    </div>
    <div class="hero-acts">
      <button class="btn" type="button" onclick={() => importOpen = true}><Icon name="inbox" size={16} />Import</button>
      <button class="new-btn" type="button" onclick={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}><Icon name="plus" size={16} />New client</button>
    </div>
  </header>

  {#if store.loadState === 'loading'}
    <div class="card skel" aria-busy="true">Loading your clients…</div>
  {:else if dayOne || !bookCount}
    <section class="card">
      <EmptyState
        kind="day-one"
        icon="clients"
        title="No clients in your book yet"
        hint="Start with the people you already work for — a name and a number is enough."
        steps={[
          'Add someone you already work for.',
          'Book their next visit.',
          'The rest fills in on its own.'
        ]}
        actionLabel="Add your first client"
        onaction={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}
        secondaryLabel="Import your list"
        onsecondary={() => importOpen = true}
        footnote="Adding somebody does not message them."
      />
    </section>
  {:else}
    <div class="stats">
      <div class="stat"><span>Lifetime revenue</span><b class="num">{money(enriched.reduce((s, c) => s + c._revenue, 0))}</b></div>
      <div class="stat"><span>Owed to you</span><b class="num" class:warn={signalCounts.owed}>{money(enriched.reduce((s, c) => s + c._unpaid, 0))}</b></div>
      <div class="stat"><span>Due to rebook</span><b class="num">{signalCounts.rebook}</b></div>
      <div class="stat"><span>On a plan</span><b class="num">{signalCounts.plan}</b></div>
    </div>

    {#if callList.length}
      <section class="card" aria-labelledby="call-h">
        <div class="head">
          <h2 id="call-h">Worth a call today</h2>
          <button class="btn ink sm" onclick={() => setFocus('attention')}>See all {signalCounts.attention}</button>
        </div>
        <div class="calls">
          {#each callList as c (c.id)}
            {@const tel = normalizePhone(c.phone || '')}
            <div class="call">
              <button class="who" onclick={() => openClient(c.id)}>
                <span class="av" style="background:{colorFor(c.name)}">{initials(c.name)}</span>
                <span class="grow"><b>{c.name}</b><span class="why {c._reason?.tone}">{c._reason?.text}</span></span>
              </button>
              <div class="acts">
                {#if tel}
                  <a class="ic" href="tel:{tel}" aria-label="Call {c.name}"><Icon name="phone" size={16} /></a>
                  <a class="ic" href="sms:{tel}" aria-label="Text {c.name}"><Icon name="messages" size={16} /></a>
                {/if}
                <button class="btn sm" onclick={() => bookFor(c)}>Book</button>
              </div>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    <section class="card book" aria-labelledby="book-h">
      <div class="tools">
        <label class="search">
          <Icon name="search" size={16} />
          <span class="sr-only">Search clients</span>
          <input type="search" bind:value={q} placeholder="Search name, phone, address…" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" />
        </label>
        <label class="sort">
          <span class="sr-only">Sort by</span>
          <select bind:value={sortKey}>
            {#each sortOptions as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
          </select>
        </label>
      </div>
      <div class="chips" role="group" aria-label="Show">
        <button class:on={!focus && !activeTag} aria-pressed={!focus && !activeTag} onclick={() => { focus = null; activeTag = null; }}>Everyone <em class="num">{bookCount}</em></button>
        {#each focusOptions as o (o.key)}
          <button class:on={focus === o.key} aria-pressed={focus === o.key} onclick={() => setFocus(o.key)}>{o.label} <em class="num">{o.n}</em></button>
        {/each}
        {#each allTags.slice(0, 4) as t (t.tag)}
          <button class="tag" class:on={activeTag === t.tag} aria-pressed={activeTag === t.tag} onclick={() => (activeTag = activeTag === t.tag ? null : t.tag)}>#{t.tag}</button>
        {/each}
      </div>

      <h2 id="book-h" class="sr-only">Client book</h2>
      <div class="rows">
        {#each filtered as c (c.id)}
          <button class="row" class:is-open={Number(drills.clientId) === Number(c.id)}
            class:is-seen={Number(lastOpened.clientId) === Number(c.id) && Number(drills.clientId) !== Number(c.id)}
            onclick={() => openClient(c.id)}
            use:longPress={{ enabled: swipeOn, onHold: () => holdRow(c) }}>
            <span class="av" style="background:{colorFor(c.name)}">{initials(c.name)}</span>
            <span class="grow">
              <b>{c.name}{#if c._vip}<i class="vip" title="Top client">Top</i>{/if}</b>
              <span>{c.address || c.phone || 'No address yet'}</span>
            </span>
            <span class="last">{#if c._reason}<span class="why {c._reason.tone}">{c._reason.text}</span>{:else}{c._last ? `Last visit ${recencyLabel(c._sinceDone)}` : c._jobs ? `${c._jobs} ${c._jobs === 1 ? 'job' : 'jobs'}` : 'No visits yet'}{/if}</span>
            <span class="amt num">{#if c._revenue || !c._booked}{money(c._revenue)}{:else}{money(c._booked)}<small>{'booked · ' + c._jobs + (c._jobs === 1 ? ' job' : ' jobs')}</small>{/if}</span>
          </button>
        {:else}
          <EmptyState
            kind="filtered"
            icon="clients"
            title={q ? 'No clients match “' + q + '”' : activeTag ? 'No clients tagged “' + activeTag + '”' : 'Nobody needs chasing here'}
            hint={q ? 'Try a different name, phone, email, or address.' : 'Every client in this view is current.'}
            actionLabel="Show everyone"
            onaction={() => { q = ''; focus = null; activeTag = null; }}
          />
        {/each}
      </div>
      {#if filtered.length}
        <p class="sub sm foot num">{filtered.length} shown · {money(totalRevenue)} lifetime{totalUnpaid ? ` · ${money(totalUnpaid)} owed` : ''}</p>
      {/if}
    </section>
  {/if}

  <ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Client actions" />
</div>

<ClientImport bind:open={importOpen} />

<style>
  .new-btn { display: inline-flex; align-items: center; gap: 8px; border: 0; border-radius: 12px; padding: 11px 18px; font: inherit; font-size: 15px; font-weight: 600; background: var(--v2-brand); color: var(--v2-bg); cursor: pointer; box-shadow: var(--v2-sh2); }
  .new-btn:hover { background: var(--v2-brand-ink); }
  .new-btn:focus-visible { outline: 2px solid var(--v2-brand); outline-offset: 2px; }
  .row .amt small { display: block; font-size: 12px; font-weight: 500; color: var(--v2-mute); }
  .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
  .stat { background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: var(--v2-r); padding: 16px 18px; display: flex; flex-direction: column; gap: 4px; box-shadow: var(--v2-sh1); }
  .stat span { font-size: 13px; color: var(--v2-mute); }
  .stat b { font-size: 26px; letter-spacing: -.02em; }
  .stat b.warn { color: var(--v2-warn); }

  .calls { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 10px; }
  .call { display: flex; align-items: center; gap: 10px; border: 1px solid var(--v2-line); border-radius: 14px; padding: 10px 10px 10px 12px; background: var(--v2-bg); }
  .who { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; border: 0; background: none; font: inherit; color: var(--v2-ink); text-align: left; cursor: pointer; padding: 0; }
  .grow { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .grow b { font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: flex; align-items: center; gap: 6px; }
  .grow > span { font-size: 13px; color: var(--v2-mute); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .why { font-size: 13px; font-weight: 600; color: var(--v2-mute); }
  .why.red, .why.amber, .why.gold { color: var(--v2-warn); }
  .why.cobalt { color: var(--v2-brand-ink); }
  .acts { display: flex; align-items: center; gap: 6px; }
  .ic { width: 36px; height: 36px; display: inline-flex; align-items: center; justify-content: center; border-radius: 10px; border: 1px solid var(--v2-line); color: var(--v2-ink); background: var(--v2-bg); }
  .ic:hover { background: var(--v2-soft); }
  .av { width: 40px; height: 40px; flex: none; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; color: var(--v2-bg); }
  .btn.sm { padding: 6px 12px; font-size: 13px; }

  .book { gap: 14px; }
  .tools { display: flex; gap: 10px; }
  .search { flex: 1; display: flex; align-items: center; gap: 10px; background: var(--v2-soft); border: 1px solid var(--v2-line); border-radius: 12px; padding: 0 14px; color: var(--v2-mute); }
  .search input { flex: 1; border: 0; background: none; font: inherit; font-size: 15px; padding: 11px 0; color: var(--v2-ink); outline: none; min-width: 0; }
  .search:focus-within { border-color: var(--v2-brand); }
  .sort select { height: 100%; border: 1px solid var(--v2-line); border-radius: 12px; background: var(--v2-bg); font: inherit; font-size: 14px; font-weight: 600; padding: 0 12px; color: var(--v2-ink); }
  .chips { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: none; }
  .chips button { flex: none; display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--v2-line); background: var(--v2-bg); border-radius: 999px; padding: 7px 13px; font: inherit; font-size: 13px; font-weight: 600; color: var(--v2-ink-2); cursor: pointer; }
  .chips button.on { background: var(--v2-ink); color: var(--v2-bg); border-color: var(--v2-ink); }
  .chips button.on em { color: inherit; opacity: .7; }
  .chips em { font-style: normal; color: var(--v2-mute); font-size: 12px; }

  .rows { display: flex; flex-direction: column; }
  .row { display: flex; align-items: center; gap: 14px; padding: 12px 6px; border: 0; border-top: 1px solid var(--v2-line); background: none; font: inherit; color: var(--v2-ink); text-align: left; cursor: pointer; border-radius: 0; }
  .row:first-child { border-top: 0; }
  .row:hover, .row.is-open { background: var(--v2-soft); }
  .row.is-seen { background: var(--v2-brand-soft); }
  .row .last { width: 220px; flex: none; font-size: 13px; color: var(--v2-mute); text-align: right; }
  .row .amt { width: 90px; flex: none; text-align: right; font-weight: 700; }
  .vip { font-style: normal; font-size: 11px; font-weight: 700; color: var(--v2-brand-ink); background: var(--v2-brand-soft); border-radius: 999px; padding: 1px 7px; }
  .foot { text-align: center; margin: 0; }

  @media (max-width: 900px) {
    .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .row .last { display: none; }
  }
  @media (max-width: 560px) {
    .stat b { font-size: 22px; }
    .call { flex-wrap: wrap; }
    .call .who { flex-basis: 100%; }
    .call .acts { flex: 1; justify-content: flex-end; }
    .row .amt { width: auto; }
  }
</style>
