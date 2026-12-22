<script>
  import { onMount } from 'svelte';
  import { jobNoun, jobNounWithArticle } from '../lib/trades.js';
  import { store, canManage } from '../lib/store.svelte.js';
  import { mapsUrl, directionsUrl } from '../lib/maps.js';
  import ActionMenu from '../lib/ActionMenu.svelte';
  import { navigate, route } from '../lib/router.svelte.js';
  import { money, daysSince, invoiceBalance, colorFor, initials, todayISO, quoteValue } from '../lib/format.js';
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
    // Outstanding per client — uses invoiceBalance (what is left on the HST-included grand) so the
    // "$X owed" chip + the Outstanding KPI tie out to the Invoices page.
    // Previously read inv.total (pre-HST), under-reporting by 13%.
    const unpaidByClient = new Map();
    for (const i of store.invoices) {
      if (i.clientId != null) withRecords.add(i.clientId);
      if (isInvoicePaid(i)) continue;
      unpaidByClient.set(i.clientId, (unpaidByClient.get(i.clientId) || 0) + invoiceBalance(i));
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

<div class="v2 rise cl">
  <header class="cl-hero">
    <div class="cl-title">
      <p class="cl-eyebrow"><Icon name="clients" size={14} />Client book</p>
      <h1>{bookCount} {bookCount === 1 ? 'client' : 'clients'}</h1>
      <p class="cl-sub">{signalCounts.attention ? `${signalCounts.attention} ${signalCounts.attention === 1 ? 'needs' : 'need'} you today. Everyone else is on rhythm.` : 'Everyone is on rhythm. Nothing to chase.'}</p>
    </div>
    <div class="cl-acts">
      <button class="cl-ghost" type="button" onclick={() => importOpen = true}><Icon name="inbox" size={16} />Import</button>
      <button class="new-btn" type="button" onclick={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}><Icon name="plus" size={16} />New client</button>
    </div>
  </header>

  {#if store.loadState === 'loading'}
    <div class="cl-card cl-skel" aria-busy="true">Loading your clients…</div>
  {:else if dayOne || !bookCount}
    <section class="cl-card">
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
    <div class="cl-grid">
      <aside class="cl-rail" aria-label="Filter the book">
        <div class="cl-ledger">
          <div><span>Lifetime</span><b class="num">{money(enriched.reduce((s, c) => s + c._revenue, 0))}</b></div>
          <div><span>Owed</span><b class="num" class:warn={signalCounts.owed}>{money(enriched.reduce((s, c) => s + c._unpaid, 0))}</b></div>
        </div>
        <p class="cl-rail-h">View</p>
        <div class="cl-lenses" role="group" aria-label="Show">
          <button type="button" class:on={!focus && !activeTag} aria-pressed={!focus && !activeTag} onclick={() => { focus = null; activeTag = null; }}><span>Everyone</span><em class="num">{bookCount}</em></button>
          {#each focusOptions as o (o.key)}
            <button type="button" class:on={focus === o.key} aria-pressed={focus === o.key} onclick={() => setFocus(o.key)}><span>{o.label}</span><em class="num">{o.n}</em></button>
          {/each}
        </div>
        {#if allTags.length}
          <p class="cl-rail-h">Tags</p>
          <div class="cl-tags" role="group" aria-label="Tags">
            {#each allTags.slice(0, 8) as t (t.tag)}
              <button type="button" class:on={activeTag === t.tag} aria-pressed={activeTag === t.tag} onclick={() => (activeTag = activeTag === t.tag ? null : t.tag)}>{t.tag}<em class="num">{t.n}</em></button>
            {/each}
          </div>
        {/if}
      </aside>

      <div class="cl-main">
        {#if callList.length && !focus && !q}
          <section class="cl-calls" aria-labelledby="call-h">
            <div class="cl-row-h">
              <h2 id="call-h">Worth a call today</h2>
              <button class="cl-link" type="button" onclick={() => setFocus('attention')}>See all {signalCounts.attention}</button>
            </div>
            <ul>
              {#each callList as c (c.id)}
                {@const tel = normalizePhone(c.phone || '')}
                <li class="cl-call">
                  <button class="cl-call-who" type="button" onclick={() => openClient(c.id)}>
                    <span class="av" style="background:{colorFor(c.name)}">{initials(c.name)}</span>
                    <span class="grow"><b>{c.name}</b><span class="why {c._reason?.tone}">{c._reason?.text}</span></span>
                  </button>
                  <div class="cl-call-acts">
                    {#if tel}
                      <a class="ic" href="tel:{tel}" aria-label="Call {c.name}"><Icon name="phone" size={16} /></a>
                      <a class="ic" href="sms:{tel}" aria-label="Text {c.name}"><Icon name="messages" size={16} /></a>
                    {/if}
                    <button class="cl-book" type="button" onclick={() => bookFor(c)}>Book</button>
                  </div>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <section class="cl-card cl-book-card" aria-labelledby="book-h">
          <div class="cl-tools">
            <label class="cl-search">
              <Icon name="search" size={16} />
              <span class="sr-only">Search clients</span>
              <input type="search" bind:value={q} placeholder="Search name, phone, address…" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" />
            </label>
            <label class="cl-sort">
              <span>Sort</span>
              <select bind:value={sortKey}>
                {#each sortOptions as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
              </select>
            </label>
          </div>

          <h2 id="book-h" class="sr-only">Client book</h2>
          <div class="cl-cols" aria-hidden="true"><span>Client</span><span>Visit rhythm</span><span class="r">Value</span></div>
          <div class="cl-rows">
            {#each filtered as c (c.id)}
              {@const cad = c._cadence || 330}
              {@const ratio = c._sinceDone != null ? Math.min(Math.max(c._sinceDone, 0) / cad, 1.5) / 1.5 : 0}
              {@const tone = recencyTone(c._sinceDone ?? Infinity, c._cadence)}
              <button class="cl-r" class:is-open={Number(drills.clientId) === Number(c.id)}
                class:is-seen={Number(lastOpened.clientId) === Number(c.id) && Number(drills.clientId) !== Number(c.id)}
                onclick={() => openClient(c.id)}
                use:longPress={{ enabled: swipeOn, onHold: () => holdRow(c) }}>
                <span class="av" style="background:{colorFor(c.name)}">{initials(c.name)}</span>
                <span class="cl-who">
                  <b>{c.name}{#if c._vip}<i class="vip">Top</i>{/if}</b>
                  <span>{c.address || c.phone || 'No address yet'}</span>
                </span>
                <span class="cl-rhythm">
                  {#if c._sinceDone != null}
                    <span class="bar {tone}"><span class="fill" style="width:{(ratio * 100).toFixed(1)}%"></span><span class="due" title="Usual gap"></span></span>
                    <span class="lbl">{#if c._reason}<span class="why {c._reason.tone}">{c._reason.text}</span>{:else}Last visit {recencyLabel(c._sinceDone)}{c._cadence ? ` · every ${Math.round(c._cadence / 7)} wk` : ''}{/if}</span>
                  {:else}
                    <span class="lbl">{#if c._reason}<span class="why {c._reason.tone}">{c._reason.text}</span>{:else}{c._jobs ? `${c._jobs} ${c._jobs === 1 ? 'job' : 'jobs'} booked` : 'No visits yet'}{/if}</span>
                  {/if}
                </span>
                <span class="amt num">{#if c._revenue || !c._booked}{money(c._revenue)}{#if c._unpaid}<small class="owed">{money(c._unpaid)} owed</small>{/if}{:else}{money(c._booked)}<small>{'booked · ' + c._jobs + (c._jobs === 1 ? ' job' : ' jobs')}</small>{/if}</span>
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
            <p class="cl-foot num">{filtered.length} shown · {money(totalRevenue)} lifetime{totalUnpaid ? ` · ${money(totalUnpaid)} owed` : ''}</p>
          {/if}
        </section>
      </div>
    </div>
  {/if}

  <ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Client actions" />
</div>

<ClientImport bind:open={importOpen} />

<style>
  .cl { display: flex; flex-direction: column; gap: 24px; max-width: 1180px; margin: 0 auto; padding: 32px 32px 64px; }
  .cl-hero { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
  .cl-eyebrow { display: inline-flex; align-items: center; gap: 8px; margin: 0 0 8px; font-size: var(--t-label); font-weight: 700; letter-spacing: .12em;  color: var(--v2-brand); }
  .cl-hero h1 { margin: 0; font-size: clamp(32px, 4vw, 44px); line-height: 1.05; letter-spacing: -.008em; font-weight: 700; color: var(--v2-ink); }
  .cl-sub { margin: 8px 0 0; font-size: 15px; line-height: 1.5; color: var(--v2-mute); text-wrap: pretty; }
  .cl-acts { display: flex; gap: 8px; }
  .cl-ghost { display: inline-flex; align-items: center; gap: 8px; padding: 11px 16px; border-radius: var(--r-lg); border: 1px solid var(--v2-line); background: var(--v2-bg); color: var(--v2-ink); font: inherit; font-size: 15px; font-weight: 600; cursor: pointer; box-shadow: var(--v2-sh1); }
  .cl-ghost:hover { border-color: var(--v2-line-2); }
  .new-btn { display: inline-flex; align-items: center; gap: 8px; border: 0; border-radius: var(--r-lg); padding: 11px 18px; font: inherit; font-size: 15px; font-weight: 600; background: var(--v2-brand); color: var(--v2-bg); cursor: pointer; box-shadow: var(--v2-sh2); }
  .new-btn:hover { background: var(--v2-brand-ink); }
  .new-btn:focus-visible, .cl-ghost:focus-visible, .cl-r:focus-visible, .cl-lenses button:focus-visible { outline: 2px solid var(--v2-brand); outline-offset: 2px; }

  .cl-card { background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: var(--v2-r, 20px); box-shadow: var(--v2-sh1); }
  .cl-skel { padding: 32px; color: var(--v2-mute); }

  .cl-grid { display: grid; grid-template-columns: 232px minmax(0, 1fr); gap: 24px; align-items: start; }
  .cl-rail { position: sticky; top: 88px; display: flex; flex-direction: column; gap: 8px; }
  .cl-ledger { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--v2-line); border: 1px solid var(--v2-line); border-radius: var(--r-lg); overflow: hidden; margin-bottom: 12px; }
  .cl-ledger div { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; background: var(--v2-bg); }
  .cl-ledger span { font-size: var(--t-label); color: var(--v2-mute); }
  .cl-ledger b { font-size: 18px; letter-spacing: -.008em; color: var(--v2-ink); }
  .cl-ledger b.warn { color: var(--v2-warn); }
  .cl-rail-h { margin: 8px 0 0; padding: 0 12px; font-size: var(--t-label); font-weight: 600; color: var(--v2-mute); }
  .cl-lenses, .cl-tags { display: flex; flex-direction: column; gap: 2px; }
  .cl-lenses button, .cl-tags button { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px; border: 1px solid transparent; border-radius: var(--r-lg); background: none; font: inherit; font-size: 14px; font-weight: 500; color: var(--v2-ink-2); text-align: left; cursor: pointer; }
  .cl-lenses button:hover, .cl-tags button:hover { background: var(--v2-soft); }
  .cl-lenses button.on, .cl-tags button.on { background: var(--v2-bg); border-color: var(--v2-line); box-shadow: var(--v2-sh1); color: var(--v2-ink); font-weight: 600; }
  .cl-lenses em, .cl-tags em { font-style: normal; font-size: var(--t-label); font-weight: 600; color: var(--v2-mute); }
  .cl-lenses button.on em { color: var(--v2-brand); }

  .cl-main { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
  .cl-row-h { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .cl-row-h h2 { margin: 0; font-size: 17px; font-weight: 600; letter-spacing: -.008em; color: var(--v2-ink); }
  .cl-link { border: 0; background: none; padding: 0; font: inherit; font-size: 14px; font-weight: 600; color: var(--v2-brand); cursor: pointer; }
  .cl-calls ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; }
  .cl-call { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 12px; background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: var(--r-lg); box-shadow: var(--v2-sh1); }
  .cl-call-who { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; border: 0; background: none; padding: 0; font: inherit; text-align: left; cursor: pointer; color: inherit; }
  .cl-call-who .grow { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .cl-call-who b { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--v2-ink); }
  .cl-call-acts { display: flex; align-items: center; gap: 4px; }
  .cl-call-acts .ic { display: grid; place-items: center; width: 34px; height: 34px; border-radius: var(--r-lg); color: var(--v2-ink-2); }
  .cl-call-acts .ic:hover { background: var(--v2-soft); color: var(--v2-ink); }
  .cl-book { padding: 7px 12px; border-radius: var(--r-lg); border: 1px solid var(--v2-line); background: var(--v2-bg); font: inherit; font-size: var(--t-sm); font-weight: 600; color: var(--v2-ink); cursor: pointer; }
  .cl-book:hover { border-color: var(--v2-brand); color: var(--v2-brand); }

  .av { flex: none; display: grid; place-items: center; width: 38px; height: 38px; border-radius: var(--r-lg); font-size: var(--t-sm); font-weight: 700; color: var(--v2-bg); }
  .why { font-size: var(--t-label); font-weight: 600; color: var(--v2-mute); }
  .why.red { color: var(--v2-warn); }
  .why.amber, .why.gold { color: var(--v2-warn); }
  .why.cobalt, .why.green { color: var(--v2-brand); }

  .cl-tools { display: flex; gap: 8px; padding: 14px; border-bottom: 1px solid var(--v2-line); }
  .cl-search { flex: 1; display: flex; align-items: center; gap: 8px; padding: 0 12px; height: 42px; border-radius: var(--r-lg); background: var(--v2-soft); color: var(--v2-mute); }
  .cl-search:focus-within { background: var(--v2-bg); box-shadow: 0 0 0 2px var(--v2-brand); }
  .cl-search input { flex: 1; min-width: 0; align-self: stretch; border: 0; outline: 0; background: none; font: inherit; font-size: 15px; color: var(--v2-ink); }
  .cl-sort { display: flex; align-items: center; gap: 8px; padding: 0 4px 0 12px; height: 42px; border: 1px solid var(--v2-line); border-radius: var(--r-lg); font-size: var(--t-sm); color: var(--v2-mute); }
  .cl-sort select { border: 0; background: none; font: inherit; font-size: 14px; font-weight: 600; color: var(--v2-ink); cursor: pointer; padding-right: 8px; }

  .cl-cols, .cl-r { display: grid; grid-template-columns: 38px minmax(0, 1.3fr) minmax(0, 1fr) 120px; gap: 14px; align-items: center; }
  .cl-cols { padding: 10px 18px; font-size: var(--t-label); font-weight: 600; color: var(--v2-mute); border-bottom: 1px solid var(--v2-line); }
  .cl-cols span:first-child { grid-column: 1 / 3; }
  .cl-cols .r { text-align: right; }
  .cl-rows { display: flex; flex-direction: column; }
  .cl-r { width: 100%; padding: 12px 18px; border: 0; border-bottom: 1px solid var(--v2-line); background: none; font: inherit; text-align: left; color: inherit; cursor: pointer; transition: background .15s var(--v2-ease, ease); }
  .cl-r:last-child { border-bottom: 0; }
  .cl-r:hover { background: var(--v2-canvas); }
  .cl-r.is-open { background: var(--v2-brand-soft); }
  .cl-r.is-seen { box-shadow: inset 3px 0 0 var(--v2-line-2); }
  .cl-who { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .cl-who b { display: flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 600; color: var(--v2-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cl-who > span { font-size: var(--t-sm); color: var(--v2-mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .vip { font-style: normal; font-size: var(--t-xs); font-weight: 700; padding: 2px 6px; border-radius: 6px; background: var(--v2-brand-soft); color: var(--v2-brand-ink); }
  .cl-rhythm { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .bar { position: relative; display: block; height: 6px; border-radius: var(--r-pill); background: var(--v2-soft); overflow: hidden; }
  .bar .fill { display: block; height: 100%; border-radius: var(--r-pill); background: var(--v2-brand); }
  .bar.amber .fill, .bar.red .fill { background: var(--v2-warn); }
  .bar.gray .fill { background: var(--v2-line-2); }
  .bar .due { position: absolute; top: 0; bottom: 0; left: 66.6%; width: 2px; background: var(--v2-ink); opacity: .25; }
  .cl-rhythm .lbl { font-size: var(--t-label); color: var(--v2-mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .amt { text-align: right; font-size: 15px; font-weight: 600; letter-spacing: -.008em; color: var(--v2-ink); }
  .amt small { display: block; font-size: var(--t-label); font-weight: 500; color: var(--v2-mute); }
  .amt small.owed { color: var(--v2-warn); font-weight: 600; }
  .cl-foot { margin: 0; padding: 12px 18px; border-top: 1px solid var(--v2-line); font-size: var(--t-sm); color: var(--v2-mute); }

  @media (max-width: 960px) {
    .cl { padding: 20px 16px 120px; gap: 18px; }
    .cl-hero { align-items: flex-start; }
    .cl-acts { width: 100%; }
    .cl-acts > * { flex: 1; justify-content: center; }
    .cl-grid { grid-template-columns: minmax(0, 1fr); gap: 16px; }
    .cl-rail { position: static; min-width: 0; }
    .cl-call-who .grow { flex: 1; }
    .cl-sort > span { display: none; }
    .cl-rail-h { display: none; }
    .cl-lenses, .cl-tags { flex-direction: row; overflow-x: auto; scrollbar-width: none; margin: 0 -16px; padding: 0 16px; gap: 6px; }
    .cl-tags { display: none; }
    .cl-lenses button { flex: none; border-color: var(--v2-line); background: var(--v2-bg); border-radius: var(--r-pill); padding: 8px 14px; }
    .cl-lenses button.on { background: var(--v2-ink); border-color: var(--v2-ink); color: var(--v2-bg); }
    .cl-lenses button.on em { color: var(--v2-bg); opacity: .7; }
    .cl-ledger { margin-bottom: 4px; }
    .cl-calls ul { grid-template-columns: minmax(0, 1fr); }
    .cl-cols { display: none; }
    .cl-r { grid-template-columns: 38px minmax(0, 1fr) auto; row-gap: 8px; padding: 14px; }
    .cl-rhythm { grid-column: 2 / 4; grid-row: 2; }
    .cl-tools { padding: 10px; }
  }
  @media (max-width: 760px) {
    /* Phone header: the top bar already says "Clients". */
    .cl { padding: 0 0 88px; gap: 14px; }
    .cl-eyebrow { display: none; }
    .cl-hero { gap: 12px; }
    .cl-hero h1 { font-size: 22px; line-height: 1.2; letter-spacing: -.008em; }
    .cl-sub { margin-top: 2px; font-size: 15px; }
    .cl-acts > * { min-height: 44px; }
  }
</style>
