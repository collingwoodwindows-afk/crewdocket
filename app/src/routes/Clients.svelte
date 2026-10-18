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
  $effect(() => { if (route.query?.import === '1') importOpen = true; });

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

  // Last-two-month revenue buckets from job.date — drives the coarse
  // month-over-month trend chip on the Lifetime revenue Metric (a delta,
  // not a chart). Pure read of store.jobs.
  const monthKeys = (() => {
    const out = [];
    const d = new Date();
    d.setDate(1);
    for (let i = 11; i >= 0; i--) {
      const m = new Date(d.getFullYear(), d.getMonth() - i, 1);
      out.push(m.getFullYear() + '-' + String(m.getMonth() + 1).padStart(2, '0'));
    }
    return out;
  })();
  const monthIdx = new Map(monthKeys.map((k, i) => [k, i]));
  const monthlyRevenue = $derived.by(() => {
    const out = new Array(12).fill(0);
    for (const j of store.jobs) {
      if (!isJobDone(j) || !isJobPaid(j)) continue;
      const key = String(j.date || '').slice(0, 7);
      if (monthIdx.has(key)) out[monthIdx.get(key)] += Number(j.total) || 0;
    }
    return out;
  });
  // Coarse month-over-month revenue trend for the KPI chip. Guarded so a zero
  // prior month doesn't produce Infinity — falls back to null (no chip).
  const revTrend = $derived.by(() => {
    const s = monthlyRevenue;
    const cur = s[s.length - 1] || 0;
    const prev = s[s.length - 2] || 0;
    if (prev <= 0) return null;
    return Math.round(((cur - prev) / prev) * 1000) / 10;
  });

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
</script>

<div class="bento">

  <!-- ───────── COMMAND HEADER ─────────
       Unboxed hero band on the shared deck scaffold (command-band + cb-stack)
       — the same skeleton Jobs/Invoices/Quotes/Crew already converted to.
       Identity row, then the four relationship-health Metrics, then search +
       sort folded into the same surface. No boxed Panel wrapper. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="cmd-id">
        <span class="eyebrow">Your customers</span>
        <h1 class="cmd-title">Clients</h1>
        <p class="cmd-sub">
          {bookCount} client{bookCount === 1 ? '' : 's'}
        </p>
      </div>
      <!-- Every other list page leads with its own New button; the client
           book was the one where adding meant hunting the top bar's menu. -->
      <div class="cmd-actions">
        <button class="band-btn" type="button" onclick={() => importOpen = true} title="Bring in your customer list from a spreadsheet or another app">
          <Icon name="inbox" size={14} />
          <span>Import</span>
        </button>
        <button class="new-btn" type="button" onclick={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}>
          <Icon name="plus" size={15} />
          <span>New client</span>
        </button>
      </div>
    </div>

    <!-- Each figure arrives when it can say something. A one-client book
         read "$0 lifetime · VIP clients 0 · Rebook radar 0 · everyone is
         current": four answers to questions nobody could ask yet. The top
         10% of fewer than ten clients is nobody; a radar needs a rhythm. -->
    {#if totalRevenue > 0 || totalUnpaid > 0 || bookCount >= 5}
    <div class="cmd-metrics">
      {#if totalRevenue > 0 || bookCount >= 5}
        <Metric
          label="Lifetime revenue"
          value={money(totalRevenue)}
          sub={filtered.length === bookCount ? `${bookCount} ${bookCount === 1 ? 'client' : 'clients'}` : `${filtered.length} of ${bookCount} shown`}
          tone="gold"
          delta={revTrend}
        />
      {/if}
      <Metric
        label="Outstanding"
        value={money(totalUnpaid)}
        sub={totalUnpaid > 0 ? 'across unpaid invoices' : 'all paid up'}
        tone={totalUnpaid > 0 ? 'negative' : 'neutral'}
      />
      {#if bookCount >= 10}
        <Metric
          label="VIP clients"
          value={String(vipCount)}
          sub="top 10% by revenue"
          tone={vipCount > 0 ? 'cobalt' : 'neutral'}
        />
      {/if}
      {#if bookCount >= 5 || overdueCount > 0}
        <Metric
          label="Rebook radar"
          value={String(overdueCount)}
          sub={overdueCount > 0 ? money(rebookValue) + ' of past business' : 'everyone is current'}
          tone={overdueCount > 0 ? 'gold' : 'neutral'}
        />
      {/if}
    </div>
    {/if}

    <div class="cmd-controls">
      <label class="cmd-search">
        <Icon name="search" size={15} />
        <input
          type="search"
          placeholder="Search name, phone, email, address…"
          bind:value={q}
          aria-label="Search clients"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="search"
        />
      </label>
      <!-- The focus chips and the tag chips below both expose `aria-pressed`;
           the sort row — the control that decides what the top of the book IS
           — was the one group in this file that didn't, so which ordering was
           active was a colour-only fact. Same grammar, all three groups. -->
      <!-- Sorting a book you can see all of at once is not a choice: the row
           arrives with the sixth client (or stays while a non-default order
           is in force, so it can be turned back). -->
      {#if enriched.length > 5 || sortKey !== 'name'}
      <div class="cmd-sort" role="group" aria-label="Sort clients">
        {#each sortOptions as opt (opt.value)}
          <button
            type="button"
            class="cmd-sort-btn"
            class:active={sortKey === opt.value}
            class:warn={opt.value === 'unpaid' && totalUnpaid > 0}
            aria-pressed={sortKey === opt.value}
            onclick={() => sortKey = opt.value}
          >{opt.label}</button>
        {/each}
      </div>
      {/if}
    </div>

    <!-- ───────── Focus ─────────
         The one control that turns the book into a worklist. Counts come
         from the whole book (they must not move when you search), and every
         signal here is already computed in `enriched` — nothing new is
         measured to draw this row. Hidden entirely when there is nothing
         to act on, so a healthy book stays quiet. -->
    {#if focusOptions.length > 0}
      <div class="focus-row" role="group" aria-label="Focus the client list">
        <span class="focus-lead">Show</span>
        <button class="tf-chip" class:on={!focus} aria-pressed={!focus} type="button" onclick={() => focus = null}>Everyone</button>
        {#each focusOptions as opt (opt.key)}
          <button
            class="tf-chip"
            class:on={focus === opt.key}
            type="button"
            aria-pressed={focus === opt.key}
            onclick={() => setFocus(opt.key)}
          >{opt.label} <span class="tf-n">{opt.n}</span></button>
        {/each}
      </div>
    {/if}

    {#if allTags.length > 0}
      <div class="tag-filter" role="group" aria-label="Filter by tag">
        <!-- Lead word mirrors the focus row above so the two read as one
             filter band on two axes — what needs doing, and who they are. -->
        <span class="focus-lead">Tags</span>
        <!-- The whole tag group had no aria-pressed at all — including the
             "All" reset, which is the chip that tells you whether a tag is
             narrowing the book in the first place. -->
        <button class="tf-chip" class:on={!activeTag} aria-pressed={!activeTag} type="button" onclick={() => activeTag = null}>All</button>
        {#each allTags as { tag, n } (tag)}
          <button class="tf-chip" class:on={activeTag === tag} aria-pressed={activeTag === tag} type="button" onclick={() => activeTag = activeTag === tag ? null : tag}>
            {tag} <span class="tf-n">{n}</span>
          </button>
        {/each}
      </div>
    {/if}
  </section>

  <!-- ───────── Top relationships ─────────
       The highest-lifetime-value clients as calm panel cards. Avatar + VIP
       marker + lifetime revenue, closed by a hairline facts row — last
       clean and visit rhythm, the two things that say how the relationship
       is actually going. Tapping a card opens that client via the shared
       openClient drill. Renders only when there's revenue to show. -->
  {#if topClients.length > 0}
    <Panel span={overdueCount > 0 && rebookList.length > 0 ? 8 : 12} class="cli-toprel">
      {#snippet header()}
        <span class="eyebrow">Top relationships</span>
        <span class="phead-meta">by lifetime value</span>
      {/snippet}

      <div class="rel-grid">
        {#each topClients as c, i (c.id)}
          {@const relDays = daysSince(c._last)}
          <button
            type="button"
            class="rel-card"
            class:vip={c._vip}
            class:is-open={drills.clientId === Number(c.id)}
            aria-current={drills.clientId === Number(c.id) ? 'true' : undefined}
            onclick={() => openClient(c.id)}
            aria-label="Open {c.name || 'client'}"
          >
            <span class="rel-rank">#{i + 1}</span>
            <span class="rel-top">
              <span class="rel-avatar" style="background: {colorFor(c.name || '?')}">
                {initials(c.name)}
                {#if c._vip}<span class="rel-crown" aria-hidden="true"><Icon name="star-fill" size={9} /></span>{/if}
              </span>
              <span class="rel-id">
                <span class="rel-name">{c.name || 'Unnamed'}</span>
                <span class="rel-meta"><span class="nw">{c._jobs} job{c._jobs === 1 ? '' : 's'}</span>{#if c._unpaid > 0}{' '}<span class="rel-owed">· {money(c._unpaid)} owed</span>{/if}</span>
              </span>
            </span>
            <span class="rel-rev mono num">{money(c._revenue)}</span>
            <span class="rel-facts">
              <span class="rel-fact">
                <span class="rf-v">
                  <span class="dot-recency" data-tone={recencyTone(relDays, c._cadence)} aria-hidden="true"></span>
                  {recencyLabel(relDays)}
                </span>
                <span class="rf-k">last {jobNoun()}</span>
              </span>
              <span class="rel-fact">
                <!-- A dash where there's an answer: too few visits to call a rhythm. -->
                <span class="rf-v" class:rf-quiet={!c._cadence}>{c._cadence ? 'about every ' + overdueLabel(c._cadence) : 'not enough visits yet'}</span>
                <span class="rf-k">visit rhythm</span>
              </span>
            </span>
          </button>
        {/each}
      </div>
    </Panel>
  {/if}

  <!-- ───────── Rebook radar ─────────
       The regulars who have slipped past their own rhythm with nothing on
       the books, most-valuable first. Each chip opens that client to
       re-engage; the header count filters the whole list down to them. -->
  {#if rebookList.length > 0}
    <Panel span={topClients.length > 0 ? 4 : 12} tone="cobalt" class="cli-radar">
      {#snippet header()}
        <span class="eyebrow radar-eye">Rebook radar</span>
        <span class="radar-count">{overdueCount}</span>
      {/snippet}

      <p class="radar-lead">
        Past their usual rhythm with nothing booked — {money(rebookValue)} of past business waiting to be asked back.
      </p>
      <div class="radar-tags">
        {#each rebookList as c (c.id)}
          <button type="button" class="radar-tag" class:is-open={drills.clientId === Number(c.id)} aria-current={drills.clientId === Number(c.id) ? 'true' : undefined} onclick={() => openClient(c.id)} aria-label="Open {c.name || 'client'}">
            <span class="radar-tag-avatar" style="background: {colorFor(c.name || '?')}">{initials(c.name)}</span>
            <span class="radar-tag-name">{(c.name || 'Client').split(/\s+/)[0]}</span>
            <span class="radar-tag-age">{c._overdueBy > 0 ? overdueLabel(c._overdueBy) + ' over' : recencyLabel(c._sinceDone)}</span>
          </button>
        {/each}
        {#if overdueCount > rebookList.length}
          <button type="button" class="radar-more" onclick={() => { focus = 'rebook'; sortKey = 'attention'; }}>+{overdueCount - rebookList.length} more</button>
        {/if}
      </div>
    </Panel>
  {/if}

  <!-- ───────── Client book (primary list) ─────────
       The main list lives inside its own Panel as a designed roster: avatar
       + VIP + revenue + owed + last-clean per row. Same openClient drill,
       same `filtered` source. -->
  <Panel span={12} class="cli-roster">
    {#snippet header()}
      <div class="phead list-phead">
        <span class="eyebrow">Client book</span>
        <h2 class="phead-title">{filtered.length} client{filtered.length === 1 ? '' : 's'}</h2>
      </div>
      <span class="phead-meta"><span class="nw">{money(totalRevenue)} lifetime</span>{#if totalUnpaid > 0}{' · '}<span class="nw">{money(totalUnpaid)} owed</span>{/if}</span>
    {/snippet}

    {#if filtered.length === 0 && dayOne && !q && !activeTag && !focus}
      <!-- The book itself is new, not filtered to nothing. Teach the loop
           once, here, where the first row of the whole product gets made. -->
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
    {:else if filtered.length === 0}
      <EmptyState
        kind={q || activeTag || focus ? 'filtered' : 'first-run'}
        icon="clients"
        title={q
          ? 'No clients match “' + q + '”'
          : activeTag
            ? 'No clients tagged “' + activeTag + '”'
            : focus
              ? 'Nobody needs chasing here'
              : 'No clients in your book yet'}
        hint={q
          ? 'Try a different name, phone, email, or address.'
          : activeTag
            ? 'Nobody carries this tag right now.'
            : focus
              ? 'Every client in this view is current. Switch back to everyone to browse the book.'
              : 'Add your first client to start building the book.'}
        actionLabel={focus ? 'Show everyone' : (activeTag ? 'Clear filter' : (q ? '' : 'New client'))}
        onaction={focus
          ? () => focus = null
          : (activeTag
            ? () => activeTag = null
            : (q ? null : () => window.dispatchEvent(new CustomEvent('quickadd:client'))))}
      />
    {:else}
      <ul class="roster">
        {#each filtered.slice(0, 200) as c (c.id)}
          {@const lastDays = daysSince(c._last)}
          {@const rTone = recencyTone(lastDays, c._cadence)}
          {@const e164 = normalizePhone(c.phone || '')}
          <li class="roster-row"
              class:is-open={drills.clientId === Number(c.id)}
              class:is-seen={drills.clientId === null && lastOpened.clientId === Number(c.id)}
              class:swipe-on={swipeOn}
              use:rowSwipe={{
                enabled: swipeOn,
                leadSelector: '.cz.lead',
                trailSelector: (e164 || c.address) ? '.cz.trail' : null,
                // A deeper commit line than the inbox (0.4): the left tray
                // holds three buttons, and it has to rest open short of it.
                threshold: 0.6,
                flick: 0.5,
                onCommit: (side) => { if (side === 'lead') bookFor(c); }
              }}
              use:longPress={{ enabled: swipeOn, onHold: () => holdRow(c) }}>
            {#if swipeOn}
              <!-- Behind the row: Book on the right-hand drag, Call · Text · Map
                   on the left. These replace the four contact circles that
                   hung under every name on a phone. -->
              <div class="cz-zones" aria-hidden="true">
                <span class="cz lead">
                  <button class="cz-btn book" type="button" tabindex="-1" aria-label="Book a job for {c.name || 'this client'}"
                    onclick={(e) => { e.stopPropagation(); bookFor(c); }}>
                    <Icon name="calendar" size={15} /><span class="cz-l">Book</span>
                  </button>
                </span>
                <span class="cz trail">
                  {#if e164}
                    <a class="cz-btn" href={'tel:' + e164} tabindex="-1" aria-label="Call {c.name || 'client'}" onclick={(e) => e.stopPropagation()}>
                      <Icon name="phone" size={15} /><span class="cz-l">Call</span>
                    </a>
                    <a class="cz-btn" href={'sms:' + e164} tabindex="-1" aria-label="Text {c.name || 'client'}" onclick={(e) => e.stopPropagation()}>
                      <Icon name="messages" size={15} /><span class="cz-l">Text</span>
                    </a>
                  {/if}
                  {#if c.address}
                    <a class="cz-btn" href={mapsUrl(c.address)} target="_blank" rel="noopener noreferrer" tabindex="-1"
                      aria-label="Directions to {c.address}" onclick={(e) => e.stopPropagation()}>
                      <Icon name="map-pin" size={15} /><span class="cz-l">Map</span>
                    </a>
                  {/if}
                </span>
              </div>
            {/if}
            <button class="roster-btn" type="button" aria-current={drills.clientId === Number(c.id) ? 'true' : undefined} onclick={() => openClient(c.id)} aria-label="Open {c.name || 'client'}">
              <span class="cli-identity">
                <span class="cli-avatar" style="background: {colorFor(c.name || '?')}">
                  {initials(c.name)}
                  {#if c._vip}<span class="cli-crown" aria-hidden="true"><Icon name="star-fill" size={8} /></span>{/if}
                </span>
                <span class="cli-id">
                  <span class="cli-name-row">
                    <span class="cli-name">{c.name || 'Unnamed'}</span>
                    {#each (Array.isArray(c.tags) ? c.tags : []).slice(0, 3) as tag (tag)}
                      <span class="cli-tag">{tag}</span>
                    {/each}
                  </span>
                  <!-- Why you'd open this today, ahead of the address. The
                       owed + last-clean columns disappear on a phone, so this
                       one line is what carries the signal in the field. -->
                  <span class="cli-sub" class:has-why={!!c._reason}>
                    {#if c._reason}
                      <span class="cli-why"><span class="dot-recency" data-tone={c._reason.tone}></span>{c._reason.text}</span>
                    {/if}
                    {#if c.address}<span class="cli-addr">{c.address}</span>{:else if !c._reason}<span class="cli-muted">No address</span>{/if}
                  </span>
                </span>
              </span>

              <span class="cli-stat">
                <!-- The figure on top, what it is underneath — "$180 booked"
                     on the money line made that row wider than its
                     neighbours and the rail ragged. -->
                {#if c._revenue > 0}
                  <span class="cli-stat-val cli-rev num">{money(c._revenue)}</span>
                {:else if c._booked > 0}
                  <span class="cli-stat-val num cli-muted" title="Booked, not done yet">{money(c._booked)}</span>
                {:else if c._jobs > 0}
                  <!-- Work done, nothing collected yet: "$0 collected", not a
                       dash over "1 job" that read as missing data. -->
                  <span class="cli-stat-val num cli-muted">{money(0)}</span>
                {:else}
                  <span class="cli-stat-val num cli-muted">—</span>
                {/if}
                <span class="cli-stat-label">{c._revenue <= 0 && c._booked > 0 ? 'booked · ' : c._revenue <= 0 && c._jobs > 0 ? 'collected · ' : ''}{c._jobs > 0 ? c._jobs + (c._jobs === 1 ? ' job' : ' jobs') : 'no jobs'}</span>
              </span>

              <span class="cli-stat cli-owedcell">
                <span class="cli-stat-val num" class:cli-owed={c._unpaid > 0}>{c._unpaid > 0 ? money(c._unpaid) : '—'}</span>
                <span class="cli-stat-label">owed</span>
              </span>

              <span class="cli-stat cli-lastcell" data-tone={rTone}>
                <span class="cli-stat-val cli-last">
                  {#if c._last}<span class="dot-recency" data-tone={rTone}></span>{recencyLabel(lastDays)}{:else}<span class="cli-muted">never</span>{/if}
                </span>
                <span class="cli-stat-label">last {jobNoun()}</span>
              </span>
            </button>

            <span class="cli-contact" onclick={(e) => e.stopPropagation()} role="presentation">
              <QuickContacts phone={c.phone} email={c.email} address={c.address} name={c.name} variant="circle" />
            </span>
          </li>
        {/each}
      </ul>

      {#if filtered.length > 200}
        <p class="more">Showing first 200 of {filtered.length}. Refine search to narrow.</p>
      {/if}
    {/if}
  </Panel>

</div>

<!-- The held row's menu — one for the list, filled by whichever row was held. -->
{#if swipeOn}
  <ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Client actions" />
{/if}


<ClientImport bind:open={importOpen} />

<style>
  /* ───────── Command header ─────────
     command-band (global) supplies the unboxed canvas + gold fade hairline.
     We style only the contents: the title block, the search + sort controls,
     and the four headline Metrics in the body. */
  /* Wrap hygiene — atomic units ("4 jobs", "$1,234 owed") never break
     mid-phrase; their container wraps between units instead. */
  .nw { white-space: nowrap; }
  .cmd-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .cmd-actions { display: flex; align-items: center; gap: var(--s-3); flex-shrink: 0; flex-wrap: wrap; }
  /* The quiet second action beside New — same as Quotes' Chase queue. */
  .band-btn {
    appearance: none; display: inline-flex; align-items: center; gap: 7px;
    font: inherit; font-size: var(--t-sm); font-weight: 600; color: var(--ink-2);
    background: transparent; border: 1px solid var(--panel-line);
    padding: 0 14px; height: 44px; border-radius: var(--r-md); cursor: pointer; white-space: nowrap;
  }
  @media (hover: hover) {
    .band-btn:hover { color: var(--ink-0); background: var(--fill-hover); border-color: var(--line-2); }
  }
  .band-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* Same filled New as Quotes/Jobs/Invoices/Leads: --accent-solid carries a
     white label at AA; below 960px the quick-add disc is the one New. */
  .new-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: #fff;
    background: var(--accent-solid);
    border: 1px solid var(--accent-edge);
    padding: 0 18px;
    height: 44px;
    border-radius: var(--r-md);
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(0,0,0,0.35);
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .new-btn:hover { background: var(--accent-solid-hover); }
  }
  .new-btn:active { background: var(--accent-solid-press); transition-duration: 0s; }
  @media (max-width: 960px) { .new-btn { display: none; } }
  .cmd-title {
    font-family: var(--font-display);
    font-size: var(--t-2xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
  }
  .cmd-sub {
    font-size: var(--t-sm);
    color: var(--ink-2);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    /* "142 relationships" is one count+noun unit — never split mid-phrase. */
    white-space: nowrap;
  }

  /* Controls — search field + segmented sort, right of the title.
     `.cmd-controls` and `.cmd-search` are the global cockpit vocabulary
     (app.css) now; the local copy here was a fifth twin of the block Jobs /
     Invoices / Quotes / Leads all deleted, and its own `.cmd-search input`
     rule sat at --t-sm (12.5px), which out-specified the global's phone rule
     and left this the one search field in the app that still zoomed iOS on
     focus. Deleted. Only the right-alignment below is genuinely this page's:
     the controls sit opposite the title here, not under it. */
  .cmd-controls { justify-content: flex-end; }

  .cmd-sort {
    display: inline-flex;
    gap: 2px;
    padding: 3px;
    background: var(--fill-rest);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
  }
  .cmd-sort-btn {
    appearance: none;
    background: transparent;
    border: none;
    cursor: pointer;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    padding: 7px 12px;
    min-height: 44px;
    border-radius: var(--r-sm);
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .cmd-sort-btn:hover { color: var(--ink-1); }
  .cmd-sort-btn.active {
    background: var(--accent-fill);
    color: var(--cwc-cobalt-2);
    box-shadow: inset 0 0 0 1px var(--accent-edge);
  }
  /* Unpaid money exists: the sort option carries an amber dot, its word stays
     ink like its neighbours. */
  .cmd-sort-btn.warn:not(.active)::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber); margin-right: 6px; vertical-align: 1px;
  }

  /* Focus row — the worklist control. Same chip vocabulary as the tag row so
     the two read as one filter band, with a quiet lead word to say what the
     chips are FOR. */
  .focus-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: var(--s-3); }
  /* Focus + tags are one band on two axes — they sit close together, not at
     the deck's full section rhythm. */
  .focus-row + .tag-filter { margin-top: 6px; }
  .focus-lead {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    margin-right: 2px;
    white-space: nowrap;
    /* Both lead words claim the same width so the two chip rows start on
       one rail instead of stepping. */
    min-width: 42px;
  }

  /* Tag filter row */
  .tag-filter { display: flex; flex-wrap: wrap; gap: 6px; margin-top: var(--s-3); }
  .tf-chip {
    appearance: none;
    display: inline-flex; align-items: center; gap: 5px;
    background: var(--bg-3); border: 1px solid var(--line);
    color: var(--ink-2); font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 4px 11px; border-radius: var(--r-md); cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  .tf-chip:hover { color: var(--ink-0); border-color: var(--line-2); }
  .tf-chip.on { color: var(--cwc-cobalt-2); background: var(--accent-fill); border-color: var(--accent-edge); }
  .tf-n { font-size: var(--t-xs); font-weight: 600; opacity: 0.7; }
  .cmd-sort-btn.warn.active {
    background: rgba(251,191,36,0.12);
    color: var(--cwc-gold);
    box-shadow: inset 0 0 0 1px rgba(251,191,36,0.32);
  }
  .cmd-sort-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  /* The four headline numbers — a designed quartet, divided by hairlines. */
  .cmd-metrics {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--s-5);
    margin-top: var(--s-2);
  }
  .cmd-metrics > :global(.metric) {
    position: relative;
    padding-left: var(--s-5);
  }
  .cmd-metrics > :global(.metric)::before {
    content: '';
    position: absolute;
    left: 0; top: 2px; bottom: 2px;
    width: 1px;
    background: var(--panel-line);
  }
  .cmd-metrics > :global(.metric:first-child) { padding-left: 0; }
  .cmd-metrics > :global(.metric:first-child)::before { display: none; }

  /* ───────── Panel header shared bits ─────────
     `.phead/.phead-title/.phead-meta` are global (app.css) — this was the
     eleventh byte-identical copy. ONE LOCAL OVERRIDE SURVIVES: the global
     meta is `white-space: nowrap` because most panels carry a single atomic
     readout, while this page's meta is two of them ("$12,345 lifetime ·
     $480 owed") with their own `.nw` spans. Nowrap on the outer span would
     push the second readout off a 375px screen instead of letting it drop to
     the next line, which is exactly what the inner spans exist to allow. */
  .phead-meta { white-space: normal; }

  /* ───────── Top relationships ─────────
     Calm panel cards (no glass) — hairline borders, ink-first lifetime
     number, a hairline facts row (last clean + rhythm). */
  .rel-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--s-3);
  }
  .rel-card {
    appearance: none;
    text-align: left;
    font: inherit;
    cursor: pointer;
    position: relative;
    display: grid;
    grid-template-columns: 1fr;
    gap: 2px;
    padding: var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: rgba(255,255,255,0.02);
    overflow: hidden;
    transition: border-color var(--d-fast) var(--ease-out),
                background var(--d-fast) var(--ease-out);
  }
  /* TWO THINGS WERE WRONG WITH THIS HOVER.
     1. It MOVED. `transform: translateY(-1px)` lifted the card the cursor was
        already on — the one rule the app forbids outright, because a row that
        jumps out from under the pointer is the reason a mis-tap happens on a
        phone that has no hover at all (the rule still applied on touch: a
        tap fires :hover, the card hops, the finger lands on the next one).
        The held mark below already says "nothing moves"; the hover it was
        modelled on did.
     2. It BORROWED GOLD. Gold on this page means VIP — `.rel-card.vip` is a
        gold border, the crown is gold, the Lifetime-revenue metric is gold.
        A plain card gaining a gold edge under the cursor read as "this one is
        becoming a VIP". Hover is an interaction state, not a rank, so it
        steps the neutral hairline exactly like every other object in the app
        (`.crew-card:hover`, `.job:hover`). The VIP rule below still deepens
        its own gold, because there the colour is the fact. */
  .rel-card:hover {
    border-color: var(--line-2);
    background: rgba(255,255,255,0.035);
  }
  .rel-card:focus-visible {
    outline: none;
    border-color: var(--accent-edge);
    box-shadow: 0 0 0 1px var(--accent-edge);
  }
  .rel-card.vip { border-color: rgba(251,191,36,0.24); }
  .rel-card.vip:hover { border-color: color-mix(in srgb, var(--cwc-gold) 42%, var(--line)); }

  /* ─── HELD — the card whose drill is open ─────────────────────────────
     Selection is a PLACE, not an event. The desktop drill is a drawer over
     a grid that stays fully visible, so the card you opened stays marked
     while the sheet is up AND after it closes — your eye returns to it
     instead of re-reading nine names.

     One rule, three expressions, all cobalt-on-fill: the held mark is the
     accent fill plus a cobalt EDGE, and the edge is whatever edge the
     object already has. This is a bordered card, so the edge is its border
     — the same two properties its hover moves, held rather than transient.
     Nothing moves — and nothing moves on hover either now (see above).
     Placed after the .vip rules so a held VIP card reads as held (its crown
     and gold rank still say VIP; only one card is ever open). */
  .rel-card.is-open,
  .rel-card.vip.is-open {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }
  @media (hover: hover) {
    /* Hover on a held card deepens the fill one step and leaves the edge
       alone — the cursor is still answered, the mark is still the mark.
       18% is the `--accent-wash-hi` rung the doctrine adds, written as the
       color-mix it will become. */
    .rel-card.is-open:hover,
    .rel-card.vip.is-open:hover {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-color: var(--accent-edge);
    }
  }
  .rel-rank {
    position: absolute;
    top: var(--s-3);
    right: var(--s-3);
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.04em;
    color: var(--ink-4);
    line-height: 1;
  }
  .rel-top {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    margin-bottom: var(--s-3);
    /* Clear the absolutely-positioned #N rank badge — long names were
       running underneath it. */
    padding-right: 34px;
    align-self: stretch;
  }
  .rel-avatar {
    position: relative;
    width: 38px; height: 38px;
    border-radius: 11px;
    color: #fff;
    font-weight: 600;
    font-size: var(--t-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-shadow: 0 1px 0 var(--edge) inset, 0 4px 12px -4px rgba(0,0,0,0.5);
  }
  .rel-crown {
    position: absolute;
    top: -5px; right: -5px;
    width: 16px; height: 16px;
    border-radius: 50%;
    background: var(--panel-2);
    /* VIP mark in ink: a star is the signal; a gold star in a gold ring
       was the brass accent the identity dropped. */
    border: 1px solid var(--line-2);
    color: var(--ink-0);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .rel-id { display: inline-flex; flex-direction: column; gap: 2px; min-width: 0; }
  .rel-name {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    line-height: 1.1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rel-meta { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  /* "· $1,234 owed" wraps below the jobs count as one whole unit. */
  .rel-owed { color: var(--ink-1); font-weight: 600; white-space: nowrap; }
  .rel-rev {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  /* Relationship facts — the freed chart room, given to the facts that
     matter: last clean + visit rhythm under a hairline. Mirrors the
     roster's value-over-label stat pattern. */
  .rel-facts {
    display: flex;
    gap: var(--s-5);
    margin-top: var(--s-3);
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .rel-fact {
    display: inline-flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .rf-v {
    display: inline-flex;
    align-items: center;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    line-height: 1.1;
    white-space: nowrap;
  }
  .rf-k {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    line-height: 1;
    white-space: nowrap;
  }

  /* ───────── Rebook radar ─────────
     A gold-toned insight panel: the big count opposite the eyebrow, a lead
     line, then the lapsed clients as tappable chips. */
  /* Ink eyebrow with the amber dot — the brass word and its gradient tick
     were the last gradient on this page. */
  .radar-eye { color: var(--ink-3); }
  .radar-eye::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber);
  }
  .radar-count {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .radar-lead {
    font-size: var(--t-sm);
    color: var(--ink-2);
    line-height: 1.45;
    font-weight: 500;
  }
  .radar-tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .radar-tag {
    appearance: none;
    font: inherit;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px 4px 4px;
    min-height: 36px;
    border-radius: var(--r-md);
    background: var(--fill-rest);
    border: 1px solid var(--line);
    color: var(--ink-1);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  /* No hover lift. */
  .radar-tag:hover { background: rgba(255,255,255,0.06); border-color: var(--line-2); }
  .radar-tag:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* Held — same law as the cards above. A chip has no left edge to rail, so
     its cobalt edge is its border. No transform: the mark is a state, and a
     chip that stays lifted reads as stuck, not as remembered. */
  .radar-tag.is-open { background: var(--accent-fill); border-color: var(--accent-edge); }
  @media (hover: hover) {
    .radar-tag.is-open:hover {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-color: var(--accent-edge);
    }
  }
  .radar-tag-avatar {
    width: 22px; height: 22px;
    border-radius: 50%;
    color: #fff;
    font-weight: 600;
    font-size: var(--t-xs);
    display: inline-flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .radar-tag-name { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); white-space: nowrap; }
  .radar-tag-age { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); white-space: nowrap; }
  /* "+N more" is a real control now — it focuses the list on the full set. */
  .radar-more {
    appearance: none;
    background: none;
    border: none;
    cursor: pointer;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    align-self: center;
    padding: 4px 6px;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out);
  }
  .radar-more:hover { color: var(--ink-0); }
  .radar-more:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  /* ───────── Client book roster ─────────
     Each row is one calm hairline card: avatar + identity on the left, three
     right-aligned stat blocks (revenue / owed / last), then the contact
     circles outside the main click target. */
  /* THE BOOK IS A LIST, NOT A STACK OF CARDS. Every client was a bordered,
     filled, rounded tile with 8px of canvas between it and the next — 33
     boxes, each one a little object, which is what made the page read as a
     grid of widgets instead of a book. Now it is the one row every list in
     the app is (G2): no fill, no box, a hairline between rows only. */
  .roster {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .roster-row {
    display: flex;
    align-items: stretch;
    gap: var(--s-2);
    border-radius: 0;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    transition: background var(--d-fast) var(--ease-out);
  }
  .roster-row:last-child { border-bottom: none; }
  /* ─── Row swipe shell (touch) ───
     Same shell as the Jobs list and the inbox: the li clips, the row button
     slides, the zones wait underneath. The contact circles leave the row —
     the drag carries Call, Text and Map, and a phone roster goes back to one
     line per client. */
  .roster-row.swipe-on { position: relative; overflow: hidden; touch-action: pan-y; }
  .roster-row.swipe-on .roster-btn {
    position: relative;
    z-index: 1;
    background-color: var(--bg-0);
    transform: translateX(var(--row-x));
    transition: background var(--d-fast) var(--ease-out), transform var(--row-t, var(--d-norm)) var(--ease-out);
    touch-action: pan-y;
  }
  .roster-row.swipe-on .cli-contact { display: none; }
  .cz-zones { position: absolute; inset: 0; display: flex; justify-content: space-between; align-items: stretch; }
  .cz { display: flex; align-items: stretch; }
  .cz.lead { width: min(92px, calc(60% - 12px)); }
  .cz.trail { width: min(210px, calc(60% - 12px)); }
  .cz.trail:empty { width: 0; }
  .cz-btn {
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
    color: var(--ink-1);
    text-decoration: none;
    cursor: pointer;
  }
  .cz-btn + .cz-btn { border-left: 1px solid var(--line); }
  .cz-btn:active { background: var(--bg-2); }
  .cz-btn.book { color: var(--accent); }
  .cz-l { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  @media (prefers-reduced-motion: reduce) { .roster-row.swipe-on .roster-btn { transition: none; } }
  @media (hover: hover) {
    .roster-row:hover { background: var(--fill-hover); }
  }
  /* Held — the accent fill, and the cobalt edge is a 2px inset rail on the
     leading edge (a borderless row has no border to light). */
  .roster-row.is-open { background: var(--accent-fill); box-shadow: inset 2px 0 0 var(--accent); }
  @media (hover: hover) {
    .roster-row.is-open:hover {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
    }
  }
  /* Seen — where you were. `.is-open` is the row whose sheet is UP; this is
     the row whose sheet you just closed, and it is deliberately an order of
     magnitude quieter: a 2px cobalt rail on the leading edge and nothing
     else, no fill, no border change. It is a landmark for the eye coming
     back down a 200-row list, not a state. Inset shadow rather than a border
     so the row does not shift by a pixel when it lights up, and it never
     paints alongside .is-open (the class is only applied with no drill up).
     Same accent, no second colour — the fill ladder stays intact. */
  .roster-row.is-seen { box-shadow: inset 2px 0 0 var(--accent-edge); }
  .roster-btn {
    appearance: none;
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 2.2fr) minmax(0, 1fr) minmax(0, 0.8fr) minmax(0, 1fr);
    align-items: center;
    gap: var(--s-4);
    padding: var(--s-3) var(--s-3) var(--s-3) var(--s-4);
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .roster-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: var(--r-md);
  }

  /* Identity cell */
  .cli-avatar {
    position: relative;
    width: 36px; height: 36px;
    border-radius: 10px;
    color: white;
    font-weight: 600;
    font-size: var(--t-xs);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-shadow: 0 1px 0 var(--edge) inset;
  }
  .cli-crown {
    position: absolute;
    top: -4px; right: -4px;
    width: 14px; height: 14px;
    border-radius: 50%;
    background: var(--panel-2);
    /* VIP mark in ink: a star is the signal; a gold star in a gold ring
       was the brass accent the identity dropped. */
    border: 1px solid var(--line-2);
    color: var(--ink-0);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  /* Identity column — avatar + name/sub grouped so the grid sees one cell. */
  .cli-identity {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .cli-id {
    display: inline-flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .cli-name-row { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
  .cli-name {
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cli-tag {
    flex: none;
    font-size: var(--t-xs); font-weight: 600;
    padding: 1px 7px; border-radius: var(--r-sm);
    color: var(--ink-2); background: var(--bg-3); border: 1px solid var(--line);
    white-space: nowrap;
  }
  .cli-sub {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 600;
    min-width: 0;
  }
  .cli-addr { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .cli-muted { color: var(--ink-3); opacity: 0.7; }
  /* The "why" — an atomic unit that never breaks or truncates; the address
     beside it gives way first. Tone lives in the dot, the words stay ink. */
  .cli-why {
    display: inline-flex;
    align-items: center;
    flex: none;
    color: var(--ink-2);
    white-space: nowrap;
  }

  /* Right-aligned stat blocks — value over a small quiet label. */
  .cli-stat {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
    min-width: 0;
  }
  .cli-stat-val {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
    white-space: nowrap;
  }
  .cli-stat-label {
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    line-height: 1;
    /* "last clean" is a two-word label, not a two-line one. */
    white-space: nowrap;
  }
  .cli-rev { color: var(--ink-0); }
  /* Owed keeps the brass — it's the one true alert state on the row. */
  .cli-owed { color: var(--ink-0); }
  .cli-last { display: inline-flex; align-items: center; font-weight: 600; color: var(--ink-1); }

  /* Recency dot — tiny status indicator before the last-clean label. */
  .dot-recency {
    width: 6px; height: 6px;
    border-radius: 50%;
    display: inline-block;
    margin-right: 6px;
    flex-shrink: 0;
  }
  .dot-recency[data-tone="green"]  { background: var(--green); }
  .dot-recency[data-tone="amber"]  { background: var(--amber); }
  .dot-recency[data-tone="red"]    { background: var(--red); }
  .dot-recency[data-tone="gold"]   { background: var(--cwc-gold); }
  .dot-recency[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }
  .dot-recency[data-tone="gray"]   { background: var(--ink-3); opacity: 0.6; }

  /* Contact circles — outside the main click target, stops propagation. */
  .cli-contact {
    display: inline-flex;
    align-items: center;
    padding-right: var(--s-3);
    flex-shrink: 0;
  }

  /* ───────── Overflow ───────── */
  .more {
    text-align: center;
    color: var(--ink-3);
    font-size: var(--t-xs);
    text-transform: none;
    letter-spacing: 0.01em;
    font-weight: 600;
    padding: var(--s-3);
  }

  /* ───────── Responsive ─────────
     The .bento grid collapses to one column < 900px (app.css). Here we
     re-flow the command header's metric quartet + control band, and the
     roster's stat columns, so nothing crowds on small screens. */
  @media (max-width: 1100px) {
    .cmd-metrics { grid-template-columns: repeat(2, 1fr); gap: var(--s-4); }
    .cmd-metrics > :global(.metric:nth-child(odd)) { padding-left: 0; }
    .cmd-metrics > :global(.metric:nth-child(odd))::before { display: none; }
  }
  @media (max-width: 900px) {
    .rel-grid { grid-template-columns: 1fr; }
    /* Drop the owed column into the meta line so the row stays legible. */
    .roster-btn {
      grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 1fr);
      gap: var(--s-3);
    }
    .cli-owedcell { display: none; }
  }
  /* ═══════════ PHONE PRE-LIST DIET (mobile-native §5.4) ═══════════
     The card grid is a DESKTOP browse surface: three columns of portrait
     cards you scan with your eyes and a mouse. On a phone .rel-grid is
     already one column (900px rule above), so "Top relationships" became
     five tall cards stacked between the command band and the actual book —
     the roster started roughly two and a half screens down.

     The phone entry points into this page are the ones in the band you can
     already reach: search, the focus chips, the tag scroller. So under
     720px the book comes up directly under them and the two browse/lookback
     surfaces demote below it. Rebook radar keeps the higher of the two
     demoted slots — it is a worklist you act on, not a leaderboard — and it
     is small (a wrapped chip row), so it costs the roster nothing.

     Order is set on EVERY child: a default 0 would jump ahead of order:1.
     The Panels are addressed through the class prop Panel already exposes
     (Panel.svelte:20, 49); :global() because that class lands on the child
     component's root, outside this file's scope hash. */
  @media (max-width: 720px) {
    /* The quartet leaves the phone: lifetime and owed are the book's own
       header line, VIPs carry their star on the row, and the rebook count is
       the radar's own title a scroll down. Same call as the other four
       cockpit pages. */
    .cmd-metrics { display: none; }
    /* The list's header, one quiet line — the page title above already says
       "Clients · 4 clients". */
    .list-phead .eyebrow { display: none; }
    .list-phead .phead-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-2); letter-spacing: 0; }
    .list-phead { align-self: center; }
    .command-band         { order: 1; }  /* identity, search, chips          */
    :global(.cli-roster)  { order: 2; }  /* THE book                         */
    :global(.cli-radar)   { order: 3; }  /* who to ask back                  */
    :global(.cli-toprel)  { order: 4; }  /* the desktop browse grid          */
  }

  @media (max-width: 720px) {
    /* Tag filter — a client book grows tags fast; wrapped chips became a
       tall block that pushed the list below the fold. One-line thumb
       scroller with the app's right-edge fade instead. */
    .tag-filter {
      flex-wrap: nowrap;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
      padding-bottom: 4px;
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .tag-filter::-webkit-scrollbar { display: none; }
    .tag-filter > * { flex-shrink: 0; }
    .tf-chip { min-height: 44px; }
    /* Focus chips get the same one-line thumb scroller as the tag row. */
    .focus-row {
      flex-wrap: nowrap;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
      padding-bottom: 4px;
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .focus-row::-webkit-scrollbar { display: none; }
    .focus-row > * { flex-shrink: 0; }
  }
  @media (max-width: 640px) {
    .cmd-controls { width: 100%; }
    /* The full-width 16px search row is in the global cockpit block (app.css)
       one step up, at 720px. */
    .cmd-sort {
      width: 100%;
      justify-content: space-between;
      /* Five nowrap sort labels can outrun a 360px viewport — scroll,
         never push the page wide. */
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
    }
    .cmd-sort::-webkit-scrollbar { display: none; }
    .cmd-metrics { gap: var(--s-3) var(--s-4); }
    /* Primary filters/actions need a full 44px hit area on a phone. */
    .radar-tag { min-height: 44px; }
    /* Contact circles shrink to 34px in the component on mobile — the row
       versions are field-critical (call/text from a truck), force 44px. */
    .cli-contact :global(.qc-btn) { min-width: 44px; min-height: 44px; }
    /* Name + tag chips clipped as one nowrap flex line — let the tags wrap
       under the name instead of overflowing the identity cell. */
    .cli-name-row { flex-wrap: wrap; }
    /* Roster → identity + a single revenue stat; contacts wrap below. */
    .roster-row { flex-wrap: wrap; }
    .roster-btn {
      grid-template-columns: minmax(0, 1fr) auto;
      width: 100%;
    }
    .cli-lastcell { display: none; }
    /* With owed + last-clean gone, the "why" line IS the signal — it takes
       the sub row outright rather than fighting the address for 340px. */
    .cli-sub.has-why .cli-addr { display: none; }
    /* Contacts hang under the name (avatar 36 + gap 10 + the row's 16 inset),
       with no hairline of their own — a rule between a client and their own
       phone button was one divider too many. */
    .cli-contact {
      width: 100%;
      padding: 0 var(--s-3) var(--s-3) calc(var(--s-4) + 46px);
      margin-top: -6px;
    }
  }

  /* ───────── The ≤560 quartet loosening (mobile-native §5.4) ─────────
     This was the last metric quartet in the app never re-examined below
     640px. At 375px it still ran the desktop geometry: a 16px column
     gutter PLUS a 20px hairline inset on the right-hand column, so the
     right pair read ~40px narrower than the left pair and Metric's own
     container query stepped ITS numbers down a size while the left pair
     stayed large — a quartet in two different type sizes.

     Same answer the other four cockpit pages already ship (Jobs:1816,
     Invoices:1668): no column gutter at all — the hairline IS the divider,
     it does not need air on both sides — and a 12px inset so both columns
     get the same measure. No new breakpoint: 560 is a cosmetic sub-tweak
     inside this page's own phone block, which the breakpoint law allows. */
  @media (max-width: 560px) {
    .cmd-metrics { grid-template-columns: 1fr 1fr; gap: var(--s-2) 0; }
    /* Even (right-hand) cells only — the ≤1100 rule already zeroes the odd
       ones and out-specifies this, which is exactly what we want. */
    .cmd-metrics > :global(.metric) { padding-left: var(--s-3); }
  }
  .rf-quiet { color: var(--ink-3); font-weight: 500; }
</style>
