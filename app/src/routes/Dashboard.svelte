<script>
  import { money, moneyExact, fmtTime, todayISO, isoOffsetDays, daysSince, NET_DAYS, daysPastDue, relativeDay, dayInSentence, invoiceDue, displayCleaner, compactNum, quoteValue, whoLabel, timeAgo as fmtTimeAgo } from '../lib/format.js';
  import { jobNoun } from '../lib/trades.js';
  import {
    isInvoicePaid, isJobDone, isJobPaid, jobCut,
    avgGapDays, isClientOverdue,
    OVERDUE_MIN_DAYS, OVERDUE_CADENCE_MULTIPLIER, activeThresholds,
    isOwner
  } from '../lib/pay.js';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import JobRow from '../lib/JobRow.svelte';
  import WeekStrip from '../lib/WeekStrip.svelte';
  import InstallHint from '../lib/InstallHint.svelte';
  import VerifyEmailHint from '../lib/VerifyEmailHint.svelte';
  import { navigate } from '../lib/router.svelte.js';
  import JobDots from '../lib/JobDots.svelte';
  import ListSkeleton from '../lib/ListSkeleton.svelte';
  import Icon from '../lib/Icon.svelte';
  import AnimatedNumber from '../lib/AnimatedNumber.svelte';

  import { store, scopedJobs, scopedInvoices, scopedClients, viewerName, canManage, cleanerOptions } from '../lib/store.svelte.js';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  import { openJob, openLead, openClient, openOwner, openInvoice, openQuote } from '../lib/drills.svelte.js';
  import { comms, startThreadsSubscription, normalizePhone, formatPhone } from '../lib/comms.svelte.js';
  import { directionsUrl } from '../lib/maps.js';
  import { toast } from '../lib/toast.svelte.js';
  import ActionMenu from '../lib/ActionMenu.svelte';

  // ─── Hold a job row for its menu (touch) ─── the crew's first screen
  // answers the same hold the Jobs list does: Open, Call, Text, Directions,
  // Copy address. Confirm stays on the Jobs list, where a swipe already
  // carries it with an Undo.
  let ctxHold = $state(null);   // { job, client }
  let ctxMenu = $state(null);
  const ctxItems = $derived.by(() => {
    const h = ctxHold;
    if (!h) return [];
    const j = h.job, c = h.client;
    const who = c?.name || j.clientName || 'the client';
    const e164 = normalizePhone(c?.phone || '');
    const addr = String(j.address || c?.address || '').trim();
    const out = [{ key: 'open', label: 'Open job', icon: 'external', onclick: () => openJob(j.id) }];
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
  function holdRow(job, client) { ctxHold = { job, client }; ctxMenu?.show(); }
  import { threadInsight } from '../lib/comms/smartParse.js';
  import { dueSeries, effectiveSeries } from '../lib/recurring.js';
  import DaySheet from '../lib/DaySheet.svelte';
  import ChaseQueue from '../lib/ChaseQueue.svelte';
  import NightBoard from '../lib/NightBoard.svelte';
  import { guide } from '../lib/guideState.svelte.js';
  import { businessName } from '../lib/business.js';
  import { wantsItLine } from '../lib/acceptTiming.js';
  import { onMount } from 'svelte';

  // Conversation intelligence feeds the dashboard: threads whose last text
  // is asking for something (a date, a booking, a reschedule). Idempotent
  // subscription — App already starts it on login; this covers demo/cold.
  onMount(() => { startThreadsSubscription(); });
  // Parse each thread ONCE ({t, ti} pairs) — threadInsight is regex-heavy,
  // and the template needs the top thread's insight anyway.
  const actionableThreads = $derived.by(() =>
    (comms.threads || [])
      .filter(t => !t.archived)
      .map(t => ({ t, ti: threadInsight(t) }))
      .filter(x => x.ti));

  let pickedDay = $state(todayISO());
  let daySheetOpen = $state(false);   // crew morning brief sheet
  let chaseOpen = $state(false);      // unified chase work queue (admin)
  let nightOpen = $state(false);      // tonight board — tomorrow's confirmations (admin)

  const today    = $derived(todayISO());
  // ─── Honest counts + a real loading voice ─────────────────────────────
  // The store's own boot flag. Before it flips, an empty list is UNKNOWN, not
  // empty — and every honest-empty branch on this page has to ask it FIRST.
  // It is declared up here with the other page-level facts because the HERO
  // now asks it too: the band used to print "Nothing scheduled" (and a $0.00
  // figure) during the second before the jobs landed, which is the same lie
  // the schedule panel below has guarded against all along.
  const dataLoading = $derived(store.loadState === 'loading');
  // Manager view: admins+sales see the full dashboard (leads, AR, etc.).
  // Cleaners get the personal "my today" view.
  const isAdmin  = $derived(canManage());
  // Brand-new WORKSPACE, not a quiet day. Read off the whole book, never off
  // `clients`/`dayJobs` — see EmptyState.isDayOne for why there is one test.
  const dayOne   = $derived(isDayOne(store));
  const clients  = $derived(isAdmin ? store.clients  : scopedClients());
  // Dashboard scheduling view is CWC (the first business) only —
  // contractor sub-jobs (Dazzle, Northern) are financial-only tracking that
  // live on /contractors. Without this filter they'd pollute "Today's
  // schedule" + the WeekStrip with houses Sam doesn't dispatch. Contractor
  // revenue still rolls up through OwnerDrill/Crew/Reports — just not on
  // the day-by-day calendar surfaces.
  const jobs     = $derived(
    (isAdmin ? store.jobs : scopedJobs()).filter(j => !j.contractorId)
  );
  const invoices = $derived(isAdmin ? store.invoices : scopedInvoices());
  // A crew member nobody has put on a job yet — the new hire who just tapped
  // the invite. The BUSINESS is not new (dayOne is false: the owner's book is
  // full), so every "quiet day" sentence on this page was wrong for them:
  // "Day off", "nothing in the next two weeks", "pick another day". It is
  // their first day on the crew, and the page says so.
  const crewNoJobs = $derived(!isAdmin && !dataLoading && jobs.length === 0);
  // "Nothing scheduled today", "… tomorrow", "… on Thursday" — relativeDay()
  // is capitalised for labels, which mid-sentence read "for Today".
  const dayPhrase = (d) => {
    const r = relativeDay(d);
    return /^(Today|Tomorrow|Yesterday)$/.test(r) ? r.toLowerCase() : 'on ' + r;
  };
  const leads    = $derived(isAdmin ? store.leads    : []);

  // Index lookups — the template and the activity feed used to run
  // clients.find()/jobs.find() per row (O(rows × store)). One Map per
  // store change makes every lookup O(1).
  const clientById = $derived(new Map(clients.map(c => [c.id, c])));
  // Built from the UNscoped store.jobs: invoice rows may point at jobs
  // (e.g. contractor sub-jobs) filtered out of the scheduling `jobs` list.
  const jobById    = $derived(new Map(store.jobs.map(j => [j.id, j])));

  // Wall clock, ticked every minute — anything time-of-day-sensitive
  // (greeting, LIVE pulse, "next:" chip, "3m ago" stamps) derives from this
  // so an idle open dashboard (counter tablet) doesn't freeze stale.
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(id);
  });

  const visibleDayJobs = $derived(
    jobs
      .filter(j => j.date === pickedDay)
      .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')))
  );

  const todaysJobs = $derived(jobs.filter(j => j.date === today));
  const todayTotal     = $derived(todaysJobs.reduce((s, j) => s + (Number(j.total) || 0), 0));
  const todayConfirmed = $derived(todaysJobs.filter(j => j.status === 'confirmed').length);
  // Use isJobDone / isJobPaid helpers (not raw status checks) so legacy
  // writes that set completedAt without flipping status, or paidAt without
  // setting payStatus, still flow into the counters. Without this, jobs
  // marked done via the legacy admin tool quietly disappeared from "Done".
  const todayDone      = $derived(todaysJobs.filter(isJobDone).length);
  // Still to confirm = not done and not yet confirmed. (todayConfirmed alone
  // counts DOWN as the day is worked, because a finished job leaves 'confirmed'.)
  const todayToConfirm = $derived(todaysJobs.filter(j => !isJobDone(j) && j.status !== 'confirmed').length);
  // Crew, not the owner: a one-person business read "1 on crew" for itself.
  const cleanersToday  = $derived(new Set(todaysJobs.map(j => j.cleaner).filter((c) => c && !isOwner(c))).size);
  const cashToday      = $derived(
    todaysJobs.filter(j => isJobPaid(j) && String(j.payMethod || '').toLowerCase() === 'cash').reduce((s, j) => s + (Number(j.total) || 0), 0)
  );

  // ─── Cleaner pay preview (scoped jobs already filtered to the viewer) ───
  // payToday: full cut on today's jobs (regardless of done/paid — what they
  //           stand to earn today). Sub-line shows how much is already done.
  // payWeek:  cuts earned across this calendar week (Sun-Sat) on DONE jobs.
  const weekRange = $derived.by(() => {
    const d = new Date(today + 'T12:00:00');
    const dow = d.getDay(); // 0=Sun
    const start = new Date(d); start.setDate(d.getDate() - dow);
    const end   = new Date(start); end.setDate(start.getDate() + 6);
    const fmt = (x) => x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
    return { start: fmt(start), end: fmt(end) };
  });
  const payToday      = $derived(todaysJobs.reduce((s, j) => s + jobCut(j), 0));
  const payTodayDone  = $derived(todaysJobs.filter(isJobDone).reduce((s, j) => s + jobCut(j), 0));
  const weekJobs      = $derived.by(() => {
    const { start, end } = weekRange;
    return jobs.filter(j => j.date && j.date >= start && j.date <= end);
  });
  const payWeek       = $derived(weekJobs.filter(isJobDone).reduce((s, j) => s + jobCut(j), 0));
  // What the week's jobs pay, done or not — the same reading the hero gives
  // for today ("Your pay today $17", earned-so-far underneath).
  const payWeekBooked = $derived(weekJobs.reduce((s, j) => s + jobCut(j), 0));
  const weekDoneCount = $derived(weekJobs.filter(isJobDone).length);

  // ─── A PREVIEW THAT DOESN'T RANK IS A PREVIEW OF NOTHING ────────────────
  // This was `invoices.filter(unpaid)` and nothing else — so the AR panel's
  // five visible rows were whichever five Firestore happened to hand back
  // first. Every other part of that panel is about AGE: each row carries an
  // aging dot (red past 30d, amber past 14d) and a "Nd overdue" stamp, and the
  // rail above it ranks its whole world by severity. The one list Sam actually
  // taps to log a payment was in arbitrary order, which means the single most
  // overdue invoice in the book could sit at position 40 and never appear on
  // the front door at all — while five fresh ones did, wearing neutral dots.
  //
  // Oldest first, undated last. An unknown date is not an old one (the same
  // rule arBuckets applies when it bins undated rows as 'fresh' rather than
  // 30-days-late), so those sort to the bottom instead of impersonating the
  // oldest debt in the book. `outstandingTotal` and the panel's count read the
  // whole array and are untouched by the ordering.
  const outstandingInvoices = $derived(
    // .filter() already hands back a fresh array, so this sorts in place on a
    // copy nobody else holds — `invoices` (and store.invoices under it) is
    // never mutated.
    invoices
      .filter(i => !isInvoicePaid(i))
      .sort((a, b) => {
        const ad = a.date || '', bd = b.date || '';
        if (!ad && !bd) return 0;
        if (!ad) return 1;
        if (!bd) return -1;
        return ad.localeCompare(bd);
      })
  );
  const outstandingTotal    = $derived(outstandingInvoices.reduce((s, i) => s + invoiceDue(i), 0));

  // Stale quotes — sent/viewed >21 days ago with no decision. These are
  // pipeline going cold; surfacing them lets Sam pick the phone up.
  const staleQuotes = $derived.by(() => {
    if (!isAdmin) return [];
    const cutoff = Date.now() - 21 * 86_400_000;
    return (store.quotes || [])
      .filter(q => {
        const s = String(q.status || '').toLowerCase();
        if (s !== 'sent' && s !== 'viewed') return false;
        const ts = Date.parse(q.sentAt || q.date || '');
        if (!Number.isFinite(ts)) return false;
        return ts < cutoff;
      })
      .sort((a, b) => Date.parse(a.sentAt || a.date || 0) - Date.parse(b.sentAt || b.date || 0));
  });
  // format.quoteValue: override → stamped grand → computed from the lines.
  // The hand-rolled chain this replaces read $0 for any quote with no stamped
  // grand, so a stale proposal could be counted in the COUNT and contribute
  // nothing to the VALUE beside it.
  const staleQuotesTotal = $derived(staleQuotes.reduce((s, q) => s + quoteValue(q), 0));

  // They opened it and haven't answered: the warmest follow-up there is.
  // A quote the customer looked at more than a day ago (shareViewed stamps
  // viewedAt/lastViewedAt), still undecided, and not yet "cold" (that row
  // takes it from three weeks). Most recently opened first.
  const openedNoAnswer = $derived.by(() => {
    if (!isAdmin) return [];
    const now = Date.now();
    const stale = new Set(staleQuotes.map(q => q.num ?? q.id));
    return (store.quotes || [])
      .filter(q => {
        if (String(q.status || '').toLowerCase() !== 'viewed' || q.deletedAt || stale.has(q.num ?? q.id)) return false;
        const seen = Date.parse(q.lastViewedAt || q.viewedAt || '');
        return Number.isFinite(seen) && now - seen > 86_400_000 && now - seen < 21 * 86_400_000;
      })
      .sort((a, b) => Date.parse(b.lastViewedAt || b.viewedAt) - Date.parse(a.lastViewedAt || a.viewedAt));
  });

  // Said yes and not booked yet — a customer accepted (on their link or by
  // phone) and no job exists for it. The most bookable thing on the board.
  const acceptedToBook = $derived.by(() => {
    if (!isAdmin) return [];
    const quotesWithJobs = new Set((store.jobs || []).filter(j => j && j.quoteId != null && !j.deletedAt).map(j => String(j.quoteId)));
    return (store.quotes || [])
      .filter(q => String(q.status || '').toLowerCase() === 'accepted' && q.convertedJobId == null && !q.deletedAt
        && !quotesWithJobs.has(String(q.id)))
      .sort((a, b) => String(a.acceptedAt || a.date || '').localeCompare(String(b.acceptedAt || b.date || '')));
  });

  // A customer asked, from their page, for another day (lib/dayAsk.js has
  // the same test — inlined here, the dashboard is on the boot path).
  const dayAsks = $derived.by(() => {
    if (!isAdmin) return [];
    return (store.jobs || [])
      .filter(j => j && !j.deletedAt && !isJobDone(j) && j.changeAsk && /^\d{4}-\d{2}-\d{2}$/.test(String(j.changeAsk.date || ''))
        && String(j.changeAsk.from || '') === String(j.date || '').slice(0, 10))
      .sort((a, b) => String(a.changeAsk.at || '').localeCompare(String(b.changeAsk.at || '')));
  });

  // The crew noted more work at a job (lib/spotted.js openSpotted — inlined: boot path).
  const crewSpotted = $derived.by(() => {
    if (!isAdmin) return [];
    const since = isoOffsetDays(todayISO(), -45);
    return (store.jobs || []).filter(j => j && !j.deletedAt && j.spotted?.text && j.spotted.quoteNum == null && !j.spotted.dismissed && String(j.spotted.at || '').slice(0, 10) >= since)
      .sort((a, b) => String(b.spotted.at).localeCompare(String(a.spotted.at)));
  });

  // A referred friend's first job is done and the customer who sent them
  // hasn't been thanked (lib/referrals.js pendingThanks — inlined: boot path).
  const referralThanks = $derived.by(() => {
    if (!isAdmin) return [];
    const doneFor = new Set((store.jobs || []).filter(isJobDone).map(j => String(j.clientId)));
    return (store.leads || []).filter(l => l && l.referredBy && !l.referralThankedAt && !l.deletedAt
      && (l._convertedTo ?? l.clientId) != null && doneFor.has(String(l._convertedTo ?? l.clientId)));
  });

  // Asked this week and nobody has answered: requests from the web form (and
  // any new lead) before they go cold. Older ones are already "Leads cooling".
  const newRequests = $derived.by(() => {
    if (!isAdmin) return [];
    return (store.leads || [])
      .filter(l => String(l.status || 'new').toLowerCase() === 'new' && !l.lastContacted
        && daysSince(l.createdAt) < activeThresholds().staleLeadDays)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  });

  // Recurring plans due within 2 weeks — the standing revenue to book.
  // Read through effectiveSeries: a visit booked by hand counts, so a plan
  // whose client is already on the calendar doesn't ask to be booked again.
  const recurringDue = $derived.by(() =>
    isAdmin ? dueSeries((store.recurringSeries || []).map((s) => effectiveSeries(s, store.jobs || [])), 14) : []);
  const recurringDueValue = $derived(recurringDue.reduce((s, x) => s + (Number(x.series.total) || 0), 0));

  // Done-but-unpaid jobs >7 days old — money sitting on the table because
  // Sam never logged how the customer paid. Most common cause: e-transfer
  // came in but markJobPaid wasn't tapped. Surfacing these as a punch list
  // makes end-of-week reconcile a 30-second job.
  const doneUnpaidJobs = $derived.by(() => {
    if (!isAdmin) return [];
    const cutoff = Date.now() - 7 * 86_400_000;
    return jobs
      .filter(j => isJobDone(j) && !isJobPaid(j))
      .filter(j => {
        const ts = Date.parse(j.date + 'T12:00:00');
        return Number.isFinite(ts) && ts < cutoff;
      })
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  });
  const doneUnpaidTotal = $derived(doneUnpaidJobs.reduce((s, j) => s + (Number(j.total) || 0), 0));

  // Invoices written and never sent — the crew marked the job done, the app
  // wrote the bill, and nobody has texted, emailed or copied the link yet.
  // The board said "Nothing needs you — the board is clean" over exactly
  // that. This week's only: older ones are already the done-unpaid row (job
  // 7+ days) and the aging-AR row, so no invoice is counted twice.
  const unsentInvoices = $derived.by(() => {
    if (!isAdmin) return [];
    return (store.invoices || [])
      .filter(i => !isInvoicePaid(i) && !i.sentAt && !i.viewedAt && invoiceDue(i) > 0)
      .filter(i => { const age = daysSince(i.date); return !Number.isFinite(age) || age <= 7; })
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  });
  const unsentTotal = $derived(unsentInvoices.reduce((s, i) => s + invoiceDue(i), 0));

  // ─── Needs-attention radar (admin) ───────────────────────────────────
  // Three forward-looking bins that prompt action, not just report history.
  //   staleLeads   — non-closed leads no one has touched in 7+ days
  //   regularsOverdue — clients with multiple past jobs whose typical interval
  //                    has elapsed without a new clean booked
  //   arBuckets    — unpaid invoices grouped by age (≤7d, 7–30d, 30+d)
  // daysSince imported from format.js (Infinity for missing/unparseable).
  const staleLeads = $derived.by(() => {
    if (!isAdmin) return [];
    const stale = [];
    for (const l of (store.leads || [])) {
      const stage = String(l.status || 'new').toLowerCase();
      if (stage === 'booked' || stage === 'lost') continue;
      const age = daysSince(l.lastContacted || l.createdAt);
      if (age >= activeThresholds().staleLeadDays) stale.push({ lead: l, age });
    }
    stale.sort((a, b) => b.age - a.age);
    return stale;
  });
  // Single-pass O(J + C·k) version of the regulars-overdue scan:
  // 1) bucket all jobs by clientId (one pass)
  // 2) per client, compute avg gap + lastDate from the bucket
  // 3) drop clients with a future-scheduled job already on the books
  // Shared threshold helpers (avgGapDays / isClientOverdue) keep this in
  // lockstep with ClientDrill's own overdue radar.
  const regularsOverdue = $derived.by(() => {
    if (!isAdmin) return [];
    const doneByClient = new Map();   // clientId → array of done job dates
    const hasUpcoming  = new Set();   // clientIds with a non-done future job
    for (const j of (store.jobs || [])) {
      if (!j.clientId) continue;
      const d = j.date || '';
      const isDoneJob = isJobDone(j);
      if (isDoneJob && d) {
        let a = doneByClient.get(j.clientId);
        if (!a) doneByClient.set(j.clientId, a = []);
        a.push(d);
      } else if (d > today) {
        hasUpcoming.add(j.clientId);
      }
    }
    const out = [];
    for (const c of (store.clients || [])) {
      if (c?.type === 'lead') continue;
      if (hasUpcoming.has(c.id)) continue;
      const dates = doneByClient.get(c.id);
      if (!dates || dates.length < 2) continue;
      const avgGap = avgGapDays(dates);
      if (!avgGap) continue;
      const lastDate = dates.reduce((mx, d) => d > mx ? d : mx, '');
      const sinceLast = daysSince(lastDate + 'T12:00:00');
      if (isClientOverdue(sinceLast, avgGap)) {
        out.push({ client: c, sinceLast, avgGap, jobs: dates.length, lastDate });
      }
    }
    out.sort((a, b) => b.sinceLast - a.sinceLast);
    // NOT capped. The rail shows the worst one and COUNTS the rest, and a
    // .slice(0, 12) here meant the count column said "12" over a book with
    // twenty lapsed regulars in it. The chase queue caps its own list because
    // it renders every row; this surface renders one.
    return out;
  });
  // AR aging — unpaid invoices grouped by how old they are.
  //
  // THREE WAYS THIS DISAGREED WITH THE LEDGER SIX INCHES BELOW IT.
  //
  //  1. MONEY. It summed `i.total` — the PRE-TAX subtotal — while the
  //     Outstanding-invoices panel on the same screen, the chase queue, the
  //     AR drill and the customer's own copy all use invoiceDue() (grand if
  //     stamped, else subtotal + 13% HST). Same invoices, two figures, ~13%
  //     apart, stacked in one eyeful on the front door.
  //  2. ZERO-DOLLAR ROWS. Sam's book carries unpaid $0 invoices — voided
  //     work, quote-converted shells, placeholders — and every one of them
  //     was counted as a thing that needs him. The chase queue and the day
  //     sheet both already apply the `due > 0` guard; this is the third.
  //  3. UNDATED ROWS. daysSince() returns Infinity for a missing date, which
  //     fell through both bins into 'old' — so an invoice with no date on it
  //     was reported to Sam as OVER THIRTY DAYS PAST DUE, while the very same
  //     invoice's aging dot in the list below rendered neutral 'fresh'. An
  //     unknown age is not a late one; it now bins where the dot already put it.
  const arBuckets = $derived.by(() => {
    if (!isAdmin) return { fresh: { count: 0, total: 0 }, mid: { count: 0, total: 0 }, old: { count: 0, total: 0 } };
    const buckets = { fresh: { count: 0, total: 0 }, mid: { count: 0, total: 0 }, old: { count: 0, total: 0 } };
    for (const i of (store.invoices || [])) {
      if (isInvoicePaid(i)) continue;
      const amt = invoiceDue(i);
      if (!(amt > 0)) continue;
      const age = daysSince(i.date);
      const bin = !Number.isFinite(age) ? 'fresh' : age <= 7 ? 'fresh' : age <= 30 ? 'mid' : 'old';
      buckets[bin].count += 1;
      buckets[bin].total += amt;
    }
    return buckets;
  });

  // Activity feed: latest done jobs, paid invoices, new leads — last 10 events
  const activity = $derived.by(() => {
    const events = [];
    // Recent done jobs (with doneAt or completedAt)
    for (const j of jobs) {
      const ts = j.doneAt || j.completedAt;
      if (ts) {
        events.push({
          kind: 'job-done',
          ts: typeof ts === 'string' ? ts : (ts.toMillis ? ts.toMillis() : Date.now()),
          j
        });
      }
    }
    // Recent paid invoices — ADMIN ONLY, same reasoning as the AR panel: for
    // a cleaner `invoices` is every invoice of every client on their route, so
    // this quietly fed them "Client X paid invoice #123 · $1,240" all the way
    // down the feed. Their own completed jobs are what belongs here.
    if (isAdmin) {
      for (const i of invoices) {
        if (i.paidAt) {
          events.push({
            kind: 'inv-paid',
            ts: typeof i.paidAt === 'string' ? i.paidAt : (i.paidAt.toMillis ? i.paidAt.toMillis() : Date.now()),
            i
          });
        }
      }
    }
    // Quotes a customer said yes to — the moment the week's money moved.
    // Admin only, with the invoices: it's a price.
    if (isAdmin) {
      for (const q of (store.quotes || [])) {
        if ((q.status === 'accepted' || q.status === 'won') && q.acceptedAt) {
          events.push({
            kind: 'quote-won',
            ts: typeof q.acceptedAt === 'string' ? q.acceptedAt : (q.acceptedAt.toMillis ? q.acceptedAt.toMillis() : Date.now()),
            q
          });
        }
      }
    }
    // Recent leads (createdAt)
    for (const l of leads) {
      const ts = l.createdAt || l.updatedAt;
      if (ts) {
        events.push({
          kind: 'lead-new',
          ts: typeof ts === 'string' ? ts : (ts.toMillis ? ts.toMillis() : Date.now()),
          l
        });
      }
    }
    // Sort newest first
    events.sort((a, b) => {
      const ta = typeof a.ts === 'string' ? Date.parse(a.ts) : a.ts;
      const tb = typeof b.ts === 'string' ? Date.parse(b.ts) : b.ts;
      return tb - ta;
    });
    // Resolve client names only for the 10 survivors, not every event.
    return events.slice(0, 10).map(ev => ev.kind === 'lead-new'
      ? ev
      : { ...ev, c: clientById.get(ev.kind === 'job-done' ? ev.j.clientId : ev.kind === 'quote-won' ? ev.q.clientId : ev.i.clientId) });
  });

  function timeAgo(ts) {
    // Reads the ticking `now` so rendered "3 min ago" stamps stay fresh; the
    // words are format.js's, shared with every other feed.
    return ts ? fmtTimeAgo(ts, now) : '';
  }

  // First name only — "Good evening, Dana", the way a person says it. The
  // full name ran the date off a phone's edge.
  const greetName = $derived(String(viewerName() || '').trim().split(/\s+/)[0] || '');
  const greeting = $derived.by(() => {
    const h = new Date(now).getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  });

  const happeningNow = $derived.by(() => {
    const d = new Date(now);
    const nowH = d.getHours() + d.getMinutes() / 60;
    return todaysJobs.find(j => {
      const [hh, mm = '0'] = String(j.time || '').split(':');
      const start = parseInt(hh, 10) + parseInt(mm, 10) / 60;
      if (isNaN(start)) return false;
      const dur = Number(j.dur) || 2;
      return nowH >= start && nowH < start + dur;
    });
  });

  // ─── Presentational-only derives (no new data math) ───────────────────
  // Everything below shapes EXISTING values into the day-ledger cells,
  // pacing lines, and display strings for the instrument-cluster top row.
  // None of it changes how data is computed, filtered, sorted, or written —
  // it reads the same `jobs` / `invoices` arrays the logic above scopes.

  // The 7-day facts the hero band prints, from ONE pass over jobs:
  //   rev7 / pay7 — per-day booked revenue / cuts (admin / cleaner column)
  //   cnt7        — per-day job counts (one dot per job in the day cells)
  //   n7          — jobs in the trailing 7-day window
  //   revPrior / payPrior — the 7 days BEFORE the window, one number each,
  //                 so the band can compare like against like: a finished
  //                 window against a window of the same shape.
  //
  // WEEKLY DELTA CHIPS USED TO BE BUILT HERE, AND THEY LIED. Six weekly
  // buckets fed pctChange() to hang a green or red % on "Done today" and
  // "Pay this week" — but the last bucket was the CURRENT week, which on a
  // Monday morning holds a single day. The chip compared that day against a
  // finished seven-day week and told a cleaner their pay was down 80% —
  // every Monday, structurally, on the one number on this page that is
  // about their money. A delta that is wrong more often than it is right is
  // worse than no delta. The two comparisons that survive are honest ones:
  // today vs the trailing daily average (todayVsAvg, beside the hero
  // figure), and the trailing 7 days vs the 7 days before them
  // (heroWeekDelta, on the day ledger) — both same-shape windows.
  //
  // `n7` counts the JOBS in the window alongside the money, because "is
  // there a week to show" is a question about whether anything happened,
  // not about whether it was worth anything — and the two answers differ (a
  // week of jobs nobody has priced yet is a real week with muted zeros).
  const trends = $derived.by(() => {
    const base = new Date(today + 'T12:00:00');
    const rev7 = new Array(7).fill(0);
    const pay7 = new Array(7).fill(0);
    const cnt7 = new Array(7).fill(0);
    let n7 = 0, revPrior = 0, payPrior = 0;
    for (const j of jobs) {
      if (!j.date) continue;
      const jd = new Date(j.date + 'T12:00:00');
      if (isNaN(jd.getTime())) continue;
      const diff = Math.round((base - jd) / 86_400_000);
      if (diff < 0 || diff > 13) continue;
      if (diff <= 6) {
        n7 += 1;
        cnt7[6 - diff] += 1;
        rev7[6 - diff] += Number(j.total) || 0;
        pay7[6 - diff] += jobCut(j);
      } else {
        revPrior += Number(j.total) || 0;
        payPrior += jobCut(j);
      }
    }
    return { rev7, pay7, cnt7, n7, revPrior, payPrior };
  });
  const last7DaysRevenue = $derived(trends.rev7);
  const last7DaysPay     = $derived(trends.pay7);
  const last7DaysJobs    = $derived(trends.n7);

  // Today vs the trailing daily average (excluding today) — a friendlier
  // "how's today pacing" read for the hero than raw day-over-day.
  const todayVsAvg = $derived.by(() => {
    const s = isAdmin ? last7DaysRevenue : last7DaysPay;
    const prior = s.slice(0, 6);
    // "A usual day" needs a few days to be usual: one earlier job made every
    // new crew member's second day "+100% vs a usual day".
    if (prior.filter(Boolean).length < 3) return null;
    const avg = prior.reduce((a, b) => a + b, 0) / prior.filter(Boolean).length;
    const curr = s[6];
    if (!avg) return null;
    // Whole percent: "+112.2%" beside a 58px figure is precision nobody acts on.
    return Math.round(((curr - avg) / avg) * 100);
  });

  // Is there a day at all? Everything the hero band asserts — the figure and
  // the pacing chip — is a statement about a day that has work in it, so they
  // hang off this one count rather than off the money.
  //
  // (A day-progress meter used to hang off it too: the band's bottom hairline
  // grew from 220px toward full bleed as jobs were marked done. It is gone.
  // The design grammar, G3, bans any progress rail "including a 1px one,
  // including one that calls itself structure" — which is word for word the
  // defence its comment made — and it restated "0/3 wrapped", printed in the
  // line directly above it. The band now carries the same plain index mark as
  // every other page opener.)
  const hasDay = $derived(todaysJobs.length > 0);

  // THE NEXT DAY WITH WORK ON IT. An empty today used to say it three ways —
  // "Nothing booked", "Nothing scheduled — quiet day…", and the schedule's
  // own empty state — and never the one thing worth knowing on a quiet
  // morning: when the work starts again. Looks two weeks out, the strip's
  // horizon; cancelled bookings are not work.
  const nextWorkDay = $derived.by(() => {
    if (hasDay) return null;
    const horizon = new Date(today + 'T12:00:00');
    horizon.setDate(horizon.getDate() + 14);
    const end = horizon.getFullYear() + '-' + String(horizon.getMonth() + 1).padStart(2, '0') + '-' + String(horizon.getDate()).padStart(2, '0');
    let date = null;
    // Work still to do: a job finished ahead of its date isn't "next on the
    // board".
    for (const j of jobs) {
      if (!j.date || j.date <= today || j.date > end || j.status === 'cancelled' || isJobDone(j)) continue;
      if (!date || j.date < date) date = j.date;
    }
    if (!date) return null;
    const day = jobs.filter(j => j.date === date && j.status !== 'cancelled' && !isJobDone(j));
    return { date, count: day.length, total: day.reduce((s, j) => s + (Number(j.total) || 0), 0) };
  });

  // The next day after the one being looked at that has work on it (two
  // weeks out) — so an empty day offers that day in one tap instead of
  // "pick another day in the strip above".
  const nextAfterPicked = $derived.by(() => {
    if (!pickedDay) return null;
    const horizon = new Date(pickedDay + 'T12:00:00');
    horizon.setDate(horizon.getDate() + 14);
    const end = horizon.getFullYear() + '-' + String(horizon.getMonth() + 1).padStart(2, '0') + '-' + String(horizon.getDate()).padStart(2, '0');
    let date = null;
    for (const j of jobs) {
      if (!j.date || j.date <= pickedDay || j.date > end || j.status === 'cancelled') continue;
      if (!date || j.date < date) date = j.date;
    }
    if (!date) return null;
    return { date, count: jobs.filter((j) => j.date === date && j.status !== 'cancelled').length };
  });
  // "tomorrow" mid-sentence; a weekday or a date keeps its capital.
  // (Lower-casing the whole thing made "picked fri, oct 9".)
  const dayInLine = dayInSentence;
  const nextDayWord = $derived(nextAfterPicked ? dayInLine(nextAfterPicked.date) : '');
  const showNextLabel = $derived(nextAfterPicked
    ? `Show ${nextDayWord} · ${nextAfterPicked.count} job${nextAfterPicked.count === 1 ? '' : 's'}` : '');

  // WORK LEFT BEHIND. A job on an earlier day (two weeks back, the strip's
  // horizon) that was never marked done or called off. A crew phone with
  // nothing today read "Day off" above a week card saying "1 to go" — the
  // job had simply fallen off the front of the board. For the owner it is
  // unrecorded work: no invoice, no pay. One tap opens the latest.
  const leftBehind = $derived.by(() => {
    const back = new Date(today + 'T12:00:00');
    back.setDate(back.getDate() - 14);
    const from = back.getFullYear() + '-' + String(back.getMonth() + 1).padStart(2, '0') + '-' + String(back.getDate()).padStart(2, '0');
    return jobs
      .filter((j) => j.date && j.date < today && j.date >= from && !isJobDone(j)
        && !['cancelled', 'canceled', 'skipped'].includes(String(j.status || '').toLowerCase()))
      .sort((a, b) => b.date.localeCompare(a.date));
  });

  // Next job still ahead today (not yet done) — surfaces "up next" in the
  // hero when nothing is actively happening. Reads the sorted day list.
  const nextJob = $derived.by(() => {
    if (happeningNow) return null;
    const d = new Date(now);
    const nowH = d.getHours() + d.getMinutes() / 60;
    return todaysJobs
      .filter(j => !isJobDone(j))
      .map(j => {
        const [hh, mm = '0'] = String(j.time || '').split(':');
        const start = parseInt(hh, 10) + parseInt(mm, 10) / 60;
        return { j, start: isNaN(start) ? Infinity : start };
      })
      .filter(x => x.start >= nowH)
      .sort((a, b) => a.start - b.start)[0]?.j || null;
  });

  // Hero money: admin sees the board, cleaner sees their pay. Mirrors the
  // exact values the old PageHeader subtitle used (todayTotal / payToday).
  const heroMoney    = $derived(isAdmin ? todayTotal : payToday);

  // ─── THE HERO FIGURE IS A MEASUREMENT, AND AN EMPTY DAY HAS NOTHING TO
  //     MEASURE ────────────────────────────────────────────────────────────
  // "$0.00" set 58px tall under "On the board today" is not a small number; it
  // is the page asserting a fact about money on a day that has no money in it,
  // and — because the cleaner's copy says it under "Your pay today" — telling
  // somebody their pay is zero on a day they were never scheduled to work.
  // It is also, on a cold database, the very first thing anyone ever sees this
  // app say. The list panels on this page have named their empty states for
  // months (see the schedule panel below, and Jobs' "No jobs on the board
  // yet"); the band above them kept printing a number instead.
  //
  // So: when the COUNT is zero the slot NAMES THE STATE, and the instrument
  // returns intact the moment one job lands. `null` means "render the figure".
  // Loading is its own answer — before the store is ready an empty day is
  // unknown, and $0.00 would be a guess dressed as a reading.
  // A QUIET DAY LEADS WITH THE NEXT ONE. With nothing on today and work
  // coming, the office's hero is that day's board — "Next on the board ·
  // Friday", its money, its jobs — instead of a 58px "Nothing booked" with
  // the useful fact demoted to a sub-line under it.
  const heroNext = $derived(isAdmin && !hasDay && !dataLoading && nextWorkDay ? nextWorkDay : null);
  const heroState = $derived(
    hasDay || heroNext ? null
      : dataLoading ? 'Checking the board…'
      : isAdmin ? 'Nothing booked'
      : crewNoJobs ? 'Nothing yet'
      : 'Day off'
  );

  // ─── SEVEN DAYS AS A LEDGER, NOT A LINE ───────────────────────────────
  // A line chart used to sit beside the hero figure. The question it
  // answered — "how does this week look" — is answered with the numbers
  // themselves now: seven hairline-ruled day cells (day, dollars, one dot
  // per job), a caption row carrying the window's exact total, and an
  // honest comparison against the seven days before it. A quiet day is a
  // muted em-dash, a day of unpriced work shows its dots over a muted zero,
  // and today reads in cobalt.
  const heroWeekVals  = $derived(isAdmin ? last7DaysRevenue : last7DaysPay);
  const heroWeekTotal = $derived(heroWeekVals.reduce((a, b) => a + b, 0));
  // Day cells — 6 days ago … today, matching the [6 - diff] indexing of
  // the trends arrays.
  const heroWeek = $derived.by(() => {
    const base = new Date(today + 'T12:00:00');
    const out = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() - (6 - i));
      out.push({
        label: i === 6 ? 'Today' : d.toLocaleDateString('en-CA', { weekday: 'short' }),
        amt: heroWeekVals[i],
        count: trends.cnt7[i],
        today: i === 6
      });
    }
    return out;
  });
  // Week-over-week: this window against the 7 days before it — two windows
  // of the same shape (see the trends note above for the partial-week delta
  // this replaced). Null when the prior window is empty: a % against zero
  // is not a comparison.
  const heroWeekPrior = $derived(isAdmin ? trends.revPrior : trends.payPrior);
  const heroWeekDelta = $derived(
    heroWeekPrior > 0
      ? Math.round(((heroWeekTotal - heroWeekPrior) / heroWeekPrior) * 100)
      : null
  );
  // Whole dollars in a ~50px cell; the caption row keeps the exact total.
  const dayMoney = (v) => '$' + Math.round(v).toLocaleString('en-CA');
  // The no-week slot says which silence this is: still loading, or a
  // genuinely empty window. (A window with jobs in it always renders the
  // cells — even at $0 it is a real week that simply hasn't been priced,
  // and the muted zeros under the dots say exactly that.)
  const heroTrendNote = $derived(
    dataLoading ? 'Loading the last 7 days…'
      : isAdmin ? 'No jobs in the last 7 days.'
      : crewNoJobs ? 'Your pay adds up here, day by day, as you close jobs.'
      : 'Nothing on your route in the last 7 days.'
  );
  const todayWeekday = new Date().toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });

  // ─── Presentational-only Atlas shaping ────────────────────────────────
  // Display strings for the new Metric panels + the hero's folded-in status
  // line. None of these change a computed value — they format existing
  // derives so the bento cells read as clean headline numbers.
  // THE SUB-LINE ANSWERS "IS THERE A DAY", NOT "IS THERE MONEY". It branched
  // on heroMoney — so a board with three jobs on it whose totals hadn't been
  // priced yet (or, for a cleaner, three jobs no pay rule has touched) printed
  // "Nothing scheduled — quiet day for follow-ups" directly above a timeline
  // showing those three jobs. The front door contradicting the schedule under
  // it is the worst thing this page can do; the honest test is whether jobs
  // exist, which is also the thing the sentence is about.
  const heroDayLine = $derived(
    todaysJobs.length > 0
      ? (isAdmin
          ? [
              `${todaysJobs.length} job${todaysJobs.length === 1 ? '' : 's'}`,
              todayDone === todaysJobs.length ? '' : (todayToConfirm > 0 ? `${todayToConfirm} to confirm` : 'all confirmed'),
              cleanersToday > 0 ? `${cleanersToday} on crew` : '',
              `${todayDone}/${todaysJobs.length} done`,
              cashToday > 0 ? `${money(cashToday)} cash in` : ''
            ].filter(Boolean).join(' · ')
          : `${payTodayDone > 0 ? money(payTodayDone) + ' earned · ' : ''}${todaysJobs.length} job${todaysJobs.length === 1 ? '' : 's'} · ${todayDone} done`)
      : dataLoading ? "Loading today's board…"
      : crewNoJobs ? (businessName() ? `You're on the crew at ${businessName()}.` : "You're on the crew.")
      : nextWorkDay ? ''
      // A brand-new business has no one to follow up — say what this line
      // will become instead.
      : dayOne && isAdmin ? 'Your first booking shows up here.'
      : (isAdmin ? 'Nothing ahead in the next two weeks — a day for follow-ups and rebooks.' : 'Nothing on your route in the next two weeks.')
  );
  // Wrap hygiene (display only): the ·-separated units of the day line, so
  // each atomic unit ("3 jobs", "2 on crew") renders in a nowrap span and the
  // LINE wraps between units — never mid-phrase. A single-part line (the
  // "Nothing scheduled…" sentence) stays freely wrappable.
  const heroDayParts = $derived(heroDayLine.split(' · '));
  // Live job (happening now) OR the next job ahead — folded into the hero as
  // a single calm status chip instead of a separate floating card.
  const livePulse = $derived.by(() => {
    if (happeningNow) {
      return { job: happeningNow, c: clientById.get(happeningNow.clientId), live: true };
    }
    if (nextJob) {
      return { job: nextJob, c: clientById.get(nextJob.clientId), live: false };
    }
    return null;
  });

  // (The admin quartet — confirmed / done / crew on / cash collected — was
  // retired into heroDayLine. See the note above the metric row's markup.)

  // ─── The cleaner's quartet is a MATRIX, not four leftovers ──────────────
  // It used to be: my jobs / pay today / pay this week / CONFIRMED — and that
  // fourth tile is the owner's job wearing a cleaner's badge. A cleaner cannot
  // confirm a booking; "2 to confirm" is a task they are structurally unable
  // to do, sitting in a quarter of the space they get. (The tile was a
  // straight copy of the admin row's first cell.)
  //
  // The four cells now read as a 2×2 — and the grid breaks to exactly 2×2 at
  // every width below 1240px, so the shape is real and not just an ordering:
  //
  //             work            pay
  //   today     jobs today      pay today
  //   week      jobs this week  pay this week
  //
  // Left column: how much is left to do. Right column: what it is worth. Top
  // row: right now. Bottom row: the paycheque taking shape. Every figure is
  // one a cleaner can act on or is owed, and all four already existed on this
  // page — nothing new is computed for them.
  // THE WEEK, NOT TODAY AGAIN. "Jobs today 0 / 1" and "Pay today $17" sat
  // one scroll under the hero that reads "Your pay today $17 · 1 job · 0
  // done" — the same two facts twice. And "Pay this week" counted only DONE
  // jobs, so a morning read "Pay today $17" beside "Pay this week $0". Both
  // tiles now say what the jobs pay, with what's earned underneath.
  const cleanerMetrics = $derived([
    {
      label: 'Jobs this week',
      value: `${weekDoneCount} / ${weekJobs.length}`,
      sub: weekJobs.length === 0 ? 'nothing on the books'
         : weekDoneCount === weekJobs.length ? 'week wrapped'
         : `${weekJobs.length - weekDoneCount} to go`,
      tone: 'neutral'
    },
    {
      label: 'Pay this week',
      value: money(payWeekBooked),
      sub: weekJobs.length === 0 ? 'nothing on the books'
         : weekDoneCount === weekJobs.length ? 'all earned'
         : payWeek > 0 ? `${money(payWeek)} earned so far`
         // "$149 · nothing earned yet" read as a contradiction: say what
         // the figure is for.
         : `for ${weekJobs.length} job${weekJobs.length === 1 ? '' : 's'} · none done yet`,
      tone: 'positive'
    }
  ]);
  const metrics = $derived(cleanerMetrics);

  // ─── THE ROW OF ZEROS A BRAND-NEW WORKSPACE USED TO OPEN WITH ────────────
  //
  // MEASURED (v2/scripts/fresh-workspace.test.mjs, zero-row workspace): this
  // row is where the owner's one money-zero and the crew's two come from, and
  // it carries eight more literal zeros beside them —
  //
  //     Confirmed today  0 / 0   no jobs today
  //     Done today       0 / 0   —
  //     Crew on          0       no crew today
  //     Cash collected   $0      no cash jobs today
  //
  // Four measurements of a business that has not started, one of them a shrug
  // ("—"), stacked directly above a panel whose empty state already says what
  // to do first. That is not an empty state; it is the app reporting that the
  // operator's day is worth nothing before they have typed anything into it.
  //
  // The band above already settled this argument for the hero figure — see
  // `heroState`: "when the COUNT is zero the slot NAMES THE STATE, and the
  // instrument returns intact the moment one job lands". A second empty state
  // here would be shouting (the schedule panel's own comment: one page, one
  // shout), so the row does the other honest thing and does not render. It is
  // a HANDOFF, not a hole: the monument immediately below it names the state
  // and carries the three steps and the button, and this row comes back — with
  // real numbers in it — the moment the workspace has a single client, job or
  // invoice.
  //
  // Gated on `dayOne` (workspace-wide, the same predicate the monument below
  // uses) and NOT on `todaysJobs.length`, so a real business having a quiet
  // Sunday still gets its instruments. `dataLoading` keeps the row present
  // while the store is still filling, so a populated workspace on a cold start
  // renders exactly what it renders today and nothing moves under Sam's crew.
  const showMetrics = $derived(dataLoading || !dayOne);

  // ═══════════ THE NEEDS-ATTENTION RAIL, AS DATA ═══════════════════════════
  //
  // WHAT WAS WRONG WITH IT. Six hand-written template blocks, each with its
  // own {#if}, its own dot, its own separators, its own number and its own
  // chevron. Three consequences, all of them visible:
  //
  //  1. The rail's honest count lived in a SECOND hand-maintained expression
  //     and had already drifted from the markup twice. Meanwhile the hero's
  //     alert chip kept a THIRD count of the same set — summing item counts
  //     from five bins, one of which (done-but-unpaid jobs) had no row on this
  //     page at all, and treating all of aging AR as a single "1". So the
  //     front door showed "14 need action" beside "5 open", about one set of
  //     facts, 300 pixels apart.
  //  2. THE NUMBER COLUMN SPOKE TWO LANGUAGES. The one column the eye sweeps
  //     down carried "$4,320", then "12", then "3", then "$960" — dollars and
  //     counts alternating in the same slot with nothing to tell them apart,
  //     which is most of why the set read as five of the same card rather than
  //     as a designed list.
  //  3. Nothing ranked. Money to collect and work to book were interleaved in
  //     declaration order, so the tone dots (red, cobalt, amber, cobalt,
  //     cobalt, amber) scanned as decoration instead of as severity.
  //
  // WHAT IT IS NOW. One array, two bands, one row template.
  //   · The NUMBER column is always a count of things needing Sam. Money moved
  //     into the row's fact, where it is a qualifier and not a unit collision.
  //   · The counts SUM: row → band rule → rail header → hero chip. Four
  //     numbers on the page, one arithmetic, true by construction.
  //   · The bands say what kind of work a row is — dollars already earned and
  //     not landed, versus a calendar that needs filling — so the rail ranks
  //     itself and the reds sit together at the top.
  //   · Every fact is a ·-joined list of atomic nowrap segments, so no row can
  //     invent its own separator and none can break mid-phrase.
  //
  // The `go` handlers below are the SAME calls the six blocks carried.
  const railSeg = (t, tone = null) => ({ t, tone });

  // Band 1 · money already earned or already quoted that hasn't landed.
  const moneyRail = $derived.by(() => {
    if (!isAdmin) return [];
    const rows = [];

    if (unsentInvoices.length > 0) {
      const top = unsentInvoices[0];               // oldest first
      rows.push({
        key: 'unsent',
        tone: 'amber',
        label: 'Invoices to send',
        fact: [
          railSeg(money(unsentTotal)),
          railSeg(clientById.get(top.clientId)?.name || top.clientName || 'Invoice #' + (top.num ?? top.id)),
          railSeg(top.date ? 'finished ' + dayPhrase(top.date) : 'not sent yet', 'dim')
        ],
        count: unsentInvoices.length,
        aria: 'Open the oldest invoice that has not been sent',
        go: () => openInvoice(top.id)
      });
    }

    // Done work with no payment logged. This was computed, totalled, and then
    // rendered NOWHERE — the most recoverable money on the page (the customer
    // has usually already paid; Sam just never tapped it) existed only as a
    // silent term in the hero's alert count.
    if (doneUnpaidJobs.length > 0) {
      const top = doneUnpaidJobs[0];               // sorted oldest first
      const age = daysSince(top.date);
      rows.push({
        key: 'done-unpaid',
        tone: 'red',
        label: 'Unpaid after the job',
        fact: [
          railSeg(money(doneUnpaidTotal)),
          railSeg(clientById.get(top.clientId)?.name || top.clientName || 'Client'),
          railSeg(Number.isFinite(age) ? `oldest ${age === 1 ? '1 day' : age + ' days'}` : 'oldest undated', 'dim')
        ],
        count: doneUnpaidJobs.length,
        aria: 'Open the oldest done-but-unpaid job',
        go: () => openJob(top.id)
      });
    }

    const arCount = arBuckets.mid.count + arBuckets.old.count;
    if (arCount > 0) {
      const f = [railSeg(money(arBuckets.mid.total + arBuckets.old.total))];
      if (arBuckets.old.count   > 0) f.push(railSeg(`${arBuckets.old.count} over 30d`, 'hot'));
      if (arBuckets.mid.count   > 0) f.push(railSeg(`${arBuckets.mid.count} aged 7–30d`));
      if (arBuckets.fresh.count > 0) f.push(railSeg(`${arBuckets.fresh.count} still fresh`, 'dim'));
      rows.push({
        key: 'ar',
        tone: 'red',
        label: 'Unpaid over a week',
        fact: f,
        count: arCount,
        aria: 'Open what clients owe',
        go: openOwner
      });
    }

    if (staleQuotes.length > 0) {
      const top = staleQuotes[0];
      const cn  = clientById.get(top.clientId);
      rows.push({
        key: 'quotes',
        tone: 'amber',
        label: 'Quotes cold',
        fact: [
          railSeg(money(staleQuotesTotal)),
          railSeg(cn?.name || top.clientName || top.contactName || 'Quote #' + (top.num ?? top.id)),
          railSeg(`sent ${dayInLine(top.sentAt || top.date)}`, 'dim')
        ],
        count: staleQuotes.length,
        aria: 'Open the coldest quote',
        go: () => openQuote(top.num ?? top.id)
      });
    }
    return rows;
  });

  // Band 2 · a calendar that needs filling — nothing here is owed yet.
  // Who a lead is when they left no name: their number, else their email.
  const leadWho = (l) => whoLabel(l);

  const bookingRail = $derived.by(() => {
    if (!isAdmin) return [];
    const rows = [];

    if (dayAsks.length > 0) {
      const top = dayAsks[0];
      const cn  = clientById.get(top.clientId);
      rows.push({
        key: 'day-asks',
        tone: 'amber',
        label: 'Asked for another day',
        fact: [
          railSeg(cn?.name || top.clientName || 'A customer'),
          railSeg(`${relativeDay(top.date)} → ${relativeDay(top.changeAsk.date)}`),
          ...(top.changeAsk.at ? [railSeg(`asked ${dayInLine(top.changeAsk.at)}`, 'dim')] : [])
        ],
        count: dayAsks.length,
        aria: 'Open the job they asked to move',
        go: () => openJob(top.id)
      });
    }

    if (crewSpotted.length > 0) {
      const top = crewSpotted[0];
      const cn  = clientById.get(top.clientId);
      rows.push({
        key: 'crew-spotted',
        tone: 'green',
        label: 'Crew spotted work',
        fact: [railSeg(cn?.name || top.clientName || 'A customer'), railSeg(top.spotted.text.length > 48 ? top.spotted.text.slice(0, 46) + '…' : top.spotted.text, 'dim')],
        count: crewSpotted.length,
        aria: 'Open the job to quote what the crew spotted',
        go: () => openJob(top.id)
      });
    }

    if (referralThanks.length > 0) {
      const top = referralThanks[0];
      rows.push({
        key: 'referral-thanks',
        tone: 'green',
        label: 'Thank a referral',
        fact: [railSeg(top.referredBy.name || 'A customer'), railSeg(`sent ${top.name || 'a friend'}`, 'dim')],
        count: referralThanks.length,
        aria: 'Open the referral to thank them',
        go: () => openLead(top.id)
      });
    }

    if (acceptedToBook.length > 0) {
      const top = acceptedToBook[0];
      const cn  = clientById.get(top.clientId);
      rows.push({
        key: 'accepted',
        tone: 'green',
        label: 'Accepted — book it',
        fact: [
          railSeg(cn?.name || top.clientName || top.contactName || 'Quote #' + (top.num ?? top.id)),
          railSeg(money(Number(top.acceptedTotal) || quoteValue(top))),
          railSeg(top.acceptedAt ? `accepted ${dayInLine(top.acceptedAt)}` : 'accepted', 'dim'),
          ...(top.requestedDate ? [railSeg('picked ' + dayInLine(top.requestedDate))]
            : wantsItLine(top.acceptedTiming) ? [railSeg(wantsItLine(top.acceptedTiming).toLowerCase().replace(/^wants it asap$/, 'wants it ASAP'))] : [])
        ],
        count: acceptedToBook.length,
        aria: 'Open the accepted quote to book it',
        go: () => openQuote(top.num ?? top.id)
      });
    }

    if (newRequests.length > 0) {
      const top = newRequests[0];
      const f = [railSeg(leadWho(top))];
      if (top.service) f.push(railSeg(top.service));
      if (top.createdAt) f.push(railSeg(relativeDay(top.createdAt), 'dim'));
      rows.push({
        key: 'new-requests',
        tone: 'amber',
        label: newRequests.every(l => l.source === 'web' || l.webLead) ? 'New requests' : 'New leads',
        fact: f,
        count: newRequests.length,
        aria: 'Open the newest request',
        go: () => openLead(top.id)
      });
    }

    if (openedNoAnswer.length > 0) {
      const top = openedNoAnswer[0];
      const cn  = clientById.get(top.clientId);
      rows.push({
        key: 'opened',
        tone: 'cobalt',
        label: 'Opened — no answer',
        fact: [
          railSeg(cn?.name || top.clientName || top.contactName || 'Quote #' + (top.num ?? top.id)),
          railSeg(money(quoteValue(top))),
          railSeg(`opened ${dayInLine(top.lastViewedAt || top.viewedAt)}`, 'dim')
        ],
        count: openedNoAnswer.length,
        aria: 'Open the quote they looked at',
        go: () => openQuote(top.num ?? top.id)
      });
    }

    if (regularsOverdue.length > 0) {
      const top = regularsOverdue[0];
      rows.push({
        key: 'regulars',
        tone: 'cobalt',
        label: 'Regulars overdue',
        fact: [
          railSeg(top.client.name || 'Client'),
          railSeg(`${top.sinceLast} days since the last ${jobNoun()}`),
          railSeg(`usually every ${top.avgGap} days`, 'dim')
        ],
        count: regularsOverdue.length,
        aria: 'Open the most overdue regular',
        go: () => openClient(top.client.id)
      });
    }

    if (recurringDue.length > 0) {
      const top = recurringDue[0];
      const cn  = clientById.get(top.series.clientId);
      rows.push({
        key: 'recurring',
        tone: 'cobalt',
        label: 'Recurring due',
        fact: [
          railSeg(cn?.name || 'Client'),
          railSeg(top.series.service || 'plan'),
          railSeg(top.status.label),
          railSeg(`${money(recurringDueValue)} standing`, 'dim')
        ],
        count: recurringDue.length,
        aria: 'Open client to book recurring',
        go: () => { if (cn) openClient(cn.id); }
      });
    }

    if (actionableThreads.length > 0) {
      const { t, ti } = actionableThreads[0];
      const f = [railSeg(t.matchedName || t.phone || 'Unknown number')];
      if (ti) f.push(railSeg(ti.label, 'dim'));
      rows.push({
        key: 'texts',
        tone: 'cobalt',
        label: 'Texts to book',
        fact: f,
        count: actionableThreads.length,
        aria: 'Open actionable texts',
        go: () => { location.hash = '#/comms?f=action'; }
      });
    }

    if (staleLeads.length > 0) {
      const top = staleLeads[0];
      rows.push({
        key: 'leads',
        tone: 'amber',
        label: 'Leads cooling',
        fact: [
          railSeg(leadWho(top.lead)),
          railSeg(Number.isFinite(top.age) ? `no word in ${top.age === 1 ? '1 day' : top.age + ' days'}` : 'never contacted', 'dim')
        ],
        count: staleLeads.length,
        aria: 'Open the coldest lead',
        go: () => openLead(top.lead.id)
      });
    }
    return rows;
  });

  // Bands carry their own subtotal so the template never does arithmetic, and
  // the rail's headline is the sum of what is actually on screen.
  const railBands = $derived(
    [
      { key: 'money',    label: 'Money on the table', rows: moneyRail },
      { key: 'bookings', label: 'Work to book',       rows: bookingRail }
    ]
      .filter(b => b.rows.length > 0)
      .map(b => ({ ...b, total: b.rows.reduce((s, r) => s + r.count, 0) }))
  );
  const insightCount = $derived(railBands.reduce((s, b) => s + b.total, 0));

  // Lists must never imply more (or less) than they show. (`dataLoading`, the
  // flag every list below asks before it claims "nothing", is declared at the
  // top of this script — the hero band reads it too.)
  // The AR punch list renders the OLDEST 5 of however many are open — see the
  // ordering note on `outstandingInvoices`. The footer says how many it isn't
  // showing, and the drill has the rest.
  const AR_PREVIEW = 5;
  const arPreview  = $derived(outstandingInvoices.slice(0, AR_PREVIEW));
  const arTruncated = $derived(outstandingInvoices.length > AR_PREVIEW);
  // "34 need action" on a phone scrolls to the Needs-attention rail — the
  // 34 are there, and there is a full screen of hero between the chip and
  // the first of them. On a desk the rail sits beside the number, so the
  // tap opens the money cockpit as it always did.
  function onAlert() {
    try {
      if (window.matchMedia('(max-width: 720px)').matches) {
        const rail = document.querySelector('.insight-rail');
        if (rail) {
          const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          rail.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
          return;
        }
      }
    } catch (_) {}
    openOwner();
  }
</script>

<div class="bento">

  <!-- ───────── COMMAND DECK — the page's one instrument ─────────
       The hero number and the day ledger are the SAME datum at two zoom
       levels: the figure is today's money, the seven ruled cells are the
       seven days that produced it — day, dollars, one dot per job. They sit
       flush in one unboxed band split by a single hairline — not two
       widgets in two cards. Reading order is meant to feel inevitable: who
       and when (eyebrow) → what is being measured (label) → the number →
       how it's pacing → the week, in numbers. The greeting is a courtesy,
       so it rides the eyebrow instead of claiming a headline. -->
  <!-- v2: the greeting is the page's headline; the money and the week sit
       below it as two separate cards. -->
  <div class="home-hello" data-span="12">
    <div class="home-hello-text">
      <span class="eyebrow">{todayWeekday}</span>
      <h1 class="home-greet">{greeting}, {greetName}.</h1>
    </div>
    <!-- The SAME number the rail below carries, because it is the same
         set of facts. On a phone this chip is the only "something needs you"
         signal above the fold. -->
    {#if isAdmin && insightCount > 0}
      <button class="hero-alert" type="button" onclick={onAlert} title="{insightCount} open — see Needs attention below">
        <span class="hero-alert-dot" aria-hidden="true"></span>
        {insightCount} need{insightCount === 1 ? 's' : ''} action
      </button>
    {/if}
  </div>

  <header class="command-band home-band" data-span="12">
    <div class="cb-main">
      <h2 class="cb-label">{heroNext ? 'Next on the board · ' + relativeDay(heroNext.date) : isAdmin ? 'On the board today' : 'Your pay today'}</h2>
      <div class="cb-money-row">
        {#if heroState}
          <!-- No day, no measurement: the slot names the state (or the fact
               that we don't know yet) instead of asserting "$0.00". The
               instrument below returns the moment one job lands. -->
          <span class="cb-money cb-money-state">{heroState}</span>
        {:else}
          <span class="cb-money">
            <AnimatedNumber value={heroNext ? heroNext.total : heroMoney} format={money} />
          </span>
        {/if}
        {#if todayVsAvg != null && heroMoney > 0}
          <!-- Pacing, not a scoreboard: a tone dot and plain text. A filled
               green/red pill next to a 58px figure fights the figure. -->
          <span class="hero-delta" class:up={todayVsAvg > 0} class:down={todayVsAvg < 0} class:flat={todayVsAvg === 0}>
            <span class="hd-dot" aria-hidden="true"></span>
            {(todayVsAvg > 0 ? '+' : '') + todayVsAvg}% vs a usual day
          </span>
        {/if}
      </div>
      <!-- IA recomposition (2026-07-08): the hero used to carry SIX focal
           points — the "happening now" card duplicated the schedule's first
           row and the % ring duplicated the DONE TODAY KPI. One focal point
           now: the money. Live state survives as a quiet inline signal. -->
      <p class="cb-sub">
        {#if nextWorkDay && !dataLoading}
          {@const nd = nextWorkDay}
          <button class="sub-live" type="button" onclick={() => pickedDay = nd.date} title="Show {relativeDay(nd.date)} in the schedule">
            {#if heroNext}<span class="nw">{nd.count} job{nd.count === 1 ? '' : 's'}</span> · nothing booked today{:else}{isAdmin ? 'Next up' : 'Next shift'} {relativeDay(nd.date)}{' · '}<span class="nw">{nd.count} job{nd.count === 1 ? '' : 's'}</span>{#if isAdmin && nd.total > 0}{' · '}<span class="nw">{money(nd.total)}</span>{/if}{/if}
          </button>
        {/if}
        {#if leftBehind.length && !dataLoading}
          {@const lb = leftBehind[0]}
          <button class="sub-live sub-behind" type="button" onclick={() => openJob(lb.id)} title="Open {lb.clientName || 'the job'} from {relativeDay(lb.date)}">
            <span class="behind-dot" aria-hidden="true"></span>{leftBehind.length === 1
              ? `${lb.service || 'A job'} ${dayPhrase(lb.date)} isn't marked done`
              : `${leftBehind.length} earlier jobs aren't marked done`}
          </button>
        {/if}
        {#each heroDayParts as part, pi}{#if part}{#if pi > 0}{' · '}{/if}<span class:nw={heroDayParts.length > 1}>{part}</span>{/if}{/each}
        {#if livePulse}
          {@const lp = livePulse}
          <button class="sub-live sub-pulse" type="button" onclick={() => openJob(lp.job.id)}>
            {#if lp.live}<span class="pulse-dot" aria-hidden="true"></span>{/if}
            {lp.live ? '' : 'Next: '}{lp.c?.name || lp.job.clientName || 'job'}<span class="nw">· {fmtTime(lp.job.time)}</span>
          </button>
        {/if}
      </p>
    </div>

    <!-- Not on day one: "No jobs in the last 7 days" beside "Nothing booked".
         The week band arrives with the first booking. -->
    {#if !(dayOne && isAdmin)}
    <div class="cb-side">
      <div class="cb-week">
        <div class="week-cap">
          <span class="week-cap-label">{isAdmin ? 'Booked, last 7 days' : 'Pay, last 7 days'}</span>
          <span class="week-cap-meta">
            {#if heroWeekDelta != null}
              <!-- Same quiet vocabulary as the hero's pacing read: muted
                   text, tone in a 6px dot, no pill. -->
              <span class="hero-delta" class:up={heroWeekDelta > 0} class:down={heroWeekDelta < 0} class:flat={heroWeekDelta === 0}>
                <span class="hd-dot" aria-hidden="true"></span>
                {(heroWeekDelta > 0 ? '+' : '') + heroWeekDelta}% vs prior 7 days
              </span>
            {/if}
            {#if last7DaysJobs > 0}
              <span class="nw">{money(heroWeekTotal)} · {last7DaysJobs} job{last7DaysJobs === 1 ? '' : 's'}</span>
            {/if}
          </span>
        </div>
        {#if last7DaysJobs > 0}
          <!-- The week as a ledger: seven hairline-ruled cells, one per day.
               The money is the fact, the dots are the jobs that made it, and
               a day with nothing in it says so with a muted em-dash instead
               of pretending to be a measurement. -->
          <ol class="week-cells" aria-label="{isAdmin ? 'Booked' : 'Pay'} by day, last 7 days">
            {#each heroWeek as day, di (di)}
              <li class="week-cell" class:is-today={day.today}
                title="{day.label} · {money(day.amt)} · {day.count} job{day.count === 1 ? '' : 's'}">
                <span class="wc-bar" aria-hidden="true" style="--h:{Math.round(100 * day.amt / Math.max(1, ...heroWeek.map((d) => d.amt)))}"></span>
                <span class="wc-day">{day.label}</span>
                <!-- Two renderings of the SAME figure, CSS-swapped at 720px:
                     a ~48px phone cell cannot hold "$12,500" at 11px, and the
                     old rail answered that by ellipsizing — a truncated
                     number is not a reading. The phone cell carries the
                     app's existing compact form ("$13k", format.js
                     compactNum), which fits every day of the week at 375px.
                     The li's title still carries the exact dollars. -->
                <span class="wc-amt" class:zero={day.amt === 0}>{#if day.count === 0 && day.amt === 0}—{:else}<span class="wc-full">{dayMoney(day.amt)}</span><span class="wc-short">${compactNum(Math.round(day.amt))}</span>{/if}</span>
                <JobDots count={day.count} />
              </li>
            {/each}
          </ol>
        {:else}
          <!-- No jobs in the window at all: one quiet line names the silence
               (see heroTrendNote) and holds the cells' footprint so the band
               doesn't jump when the first job lands. -->
          <p class="trend-empty">{heroTrendNote}</p>
        {/if}
      </div>
    </div>
    {/if}
  </header>

  <!-- iPhone in Safari, not yet installed: the two taps that fix it. Once. -->
  <VerifyEmailHint />
  <InstallHint />

  {#if isAdmin}
    <!-- The front door to "Tell CrewDocket": one tap from home, on every screen size. -->
    <button type="button" class="tell-door" data-span="12" onclick={() => navigate('/tell')}>
      <span class="tell-door-i" aria-hidden="true"><Icon name="sparkle" size={18} /></span>
      <span class="tell-door-q">Tell CrewDocket what to do…</span>
      <span class="tell-door-h">Type, talk or paste a screenshot</span>
    </button>
  {/if}

  <!-- ───────── Metric row ─────────
       The SAME instrument the four cockpit pages carry: four headline numbers
       as one hairline-divided open row, not four boxes. None of these four
       navigates anywhere, so none carries hover — on every page in this app
       the presence of hover IS the affordance vocabulary. -->
  <!-- THE OWNER'S QUARTET IS GONE (2026-09-13). Its four cells — confirmed,
       done, crew on, cash collected — are the hero's sub line now
       (heroDayLine: "3 jobs · all confirmed · 2 on crew · 0/3 done · $X cash
       in"), so the band printed the same four facts twice, one row apart, the
       second time as four tiles. The crew member's quartet stays: its week
       figures are said nowhere else on their page. -->
  <!-- Not for the new hire: four tiles of 0 / 0 and $0 under a page that
       already says they have nothing assigned yet. -->
  {#if showMetrics && !isAdmin && !crewNoJobs}
    <div class="cmd-metrics cmd-metrics-pair" data-span="12">
      {#each metrics as m (m.label)}
        <div class="cmd-metric cmd-metric-static">
          <Metric label={m.label} value={m.value} sub={m.sub} tone={m.tone} />
        </div>
      {/each}
    </div>
  {/if}

  <!-- ───────── Today's schedule (primary timeline) ─────────
       The week strip scrubs the date; the list below re-renders. JobRow +
       WeekStrip onSelect untouched. This is the page's main list panel.

       SPANS THE FULL GRID FOR A CLEANER. The 8-of-12 measure exists to leave
       a 4-column track for the needs-attention rail, and that rail is admin
       only — so a cleaner's page carried the owner's layout with a hole in it
       where the owner's content had been removed. For them this panel IS the
       page, and it gets the whole width. -->
  <Panel span={isAdmin && !dayOne ? 8 : 12} class={dayOne && isAdmin ? 'dash-schedule dash-first' : 'dash-schedule'}>
    {#snippet header()}
      <!-- Same three parts as every list panel in the cockpit: eyebrow says
           WHICH view, the title is the honest count, the meta carries the
           money. (This used to lead with a prose title and bury the count.) -->
      <div class="phead">
        <!-- An empty today under a hero that already says "Nothing booked":
             the panel names what it holds instead — the strip's two weeks. -->
        {#if heroState && pickedDay === today && visibleDayJobs.length === 0}
          <span class="eyebrow">Schedule</span>
          <h2 class="phead-title">The next two weeks</h2>
        {:else}
          <span class="eyebrow">{pickedDay === today ? "Today's schedule" : 'Schedule · ' + relativeDay(pickedDay)}</span>
          <h2 class="phead-title">{visibleDayJobs.length === 0 ? 'Nothing booked' : visibleDayJobs.length + ' job' + (visibleDayJobs.length === 1 ? '' : 's')}</h2>
        {/if}
      </div>
      <!-- For the owner on TODAY this is the hero's own figure, a few lines up. -->
      {#if visibleDayJobs.length > 0 && !(isAdmin && pickedDay === today)}
        <span class="phead-meta">{isAdmin ? money(visibleDayJobs.reduce((s,j) => s + (Number(j.total) || 0), 0)) : money(visibleDayJobs.reduce((s, j) => s + jobCut(j), 0)) + ' your pay'}</span>
      {/if}
      <!-- PHONE FOLD BUDGET (mobile-native §5.3): under 720px the two sheets
           that ALSO live in the quick-add FAB leave this header, so it comes
           back to eyebrow / count / money. The FAB is `canManage()`-gated
           (App.svelte:267), so the drop is admin-only: for a cleaner the FAB
           does not exist and Day sheet is their one action — it stays, full
           width. `phead-actions-thin` keeps the admin's remaining sheet as a
           compact pill on the header line instead of claiming a whole row. -->
      <span class="phead-actions" class:phead-actions-thin={isAdmin}>
        <!-- For Sam this is one of three sheets. For a cleaner it is THE tool
             on THE page — their route, their access notes, their weather, and
             the on-my-way / start / done ladder they drive the day from — and
             it was sitting in identical ghost chrome to two buttons they never
             see. When it's the only action in the row, it looks like one. -->
        <!-- A cleaner's empty day has no brief to read: the button opened a
             sheet with nothing on it, under a sentence saying so. -->
        {#if isAdmin || visibleDayJobs.length > 0}
          <button
            class="phead-btn"
            class:phead-btn-primary={!isAdmin}
            class:phead-btn-fab={isAdmin}
            type="button"
            onclick={() => daySheetOpen = true}
            title="The crew's morning brief for this day — route, weather, access notes, flags"
          >
            Day sheet
          </button>
        {/if}
        {#if isAdmin}
          <button class="phead-btn phead-btn-fab" type="button" onclick={() => chaseOpen = true} title="Everything worth chasing — overdue money, stalled quotes, overdue regulars, cooling leads">
            Chase queue
          </button>
          <!-- NOT tagged phead-btn-fab: the night board has no other door in
               the app (grep: NightBoard is mounted here and nowhere else), so
               dropping it on phone would delete the feature from the primary
               device rather than de-duplicate it. It survives as the one
               compact pill in the thinned header. -->
          <button class="phead-btn" type="button" onclick={() => nightOpen = true} title="Tomorrow at a glance — confirmed stops, who still needs a confirmation text, weather risk">
            Tomorrow
          </button>
        {/if}
      </span>
    {/snippet}

    <!-- One strip: the day picker carries the forecast (see WeekStrip). -->
    {#if !(dayOne && isAdmin)}<div class="schedule-week"><WeekStrip {jobs} bind:selected={pickedDay} /></div>{/if}

    {#if dataLoading && visibleDayJobs.length === 0}
      <!-- LOADING, not empty. Until the store says 'ready' an empty day is
           unknown, and telling Sam "nothing scheduled" before the jobs land
           is the one lie a dispatch board must never tell. -->
      <ListSkeleton rows={3} cols={['58px', '1fr', '84px']} note="Loading today's board" />
    {:else if visibleDayJobs.length === 0}
      <!-- THIS PAGE'S ONE MONUMENT, and only on day one. A page whose three
           panels each shout "add your first client" is a page shouting, so
           the AR panel and the activity feed below stay quiet.
           Every other day this is a DAY that is empty, not a BOOK — the user
           is holding a day picker, so it takes the filtered weight (inline
           glyph, two-thirds the air) rather than a monument that pushes the
           strip half a screen up. Same two actions as before. -->
      {#if dayOne && isAdmin && guide.present && guide.next && guide.next.id !== 'client'}
        <!-- The guide is waiting on a different first step (prices, usually):
             Home says the same thing instead of a second "start here". -->
        <EmptyState
          kind="day-one"
          icon="calendar"
          title={guide.next.label}
          hint={guide.next.line}
          actionLabel={guide.next.cta}
          onaction={guide.next.act}
          secondaryLabel="Add your first client"
          onsecondary={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}
        />
      {:else if dayOne && isAdmin}
        <EmptyState
          kind="day-one"
          icon="calendar"
          title="Start with a customer"
          hint="A name and a phone number is enough. Book them in, and your day starts right here every morning."
          steps={guide.present ? [] : [
            'Add a client — a name and a phone number is enough.',
            'Book them a job on the calendar.',
            'Mark it done; the invoice is already written.'
          ]}
          actionLabel="Add your first client"
          onaction={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}
          secondaryLabel="Open the calendar"
          secondaryHref="#/calendar"
          footnote={guide.present ? '' : 'Nothing here texts anyone. You decide when a confirmation goes out.'}
        />
      {:else if dayOne || crewNoJobs}
        <!-- A CREW MEMBER WITH NOTHING ASSIGNED — on an empty workspace, or
             the new hire on a busy one (crewNoJobs). They were
             getting the filtered state below, which tells them to "put
             something on the board" and hands them a "Schedule a job" button —
             a button that does literally nothing on their device: the listener
             for `quickadd:job` lives in <QuickAdds />, which App.svelte mounts
             behind `canManage()`. A dead control on the crew's home screen,
             next to a sentence instructing them to do a thing the app will not
             let them do.
             `waiting` is the kind built for exactly this: nothing here yet, and
             the person looking is not the one who fills it. So it says what
             fills it and who fills it, and offers no button rather than a
             button that lies. -->
        <EmptyState
          kind="waiting"
          icon="calendar"
          title="No jobs assigned to you yet"
          hint="When a job is booked with your name on it, your day shows up here — stops in order, addresses, and any access notes left for you."
        />
      {:else if isAdmin}
        <!-- The panel's own title already says "Nothing booked" (and the hero
             said "nothing booked today"): no third heading here — just the two
             moves, and the one fact the header can't hold. -->
        <EmptyState
          kind="filtered"
          icon="calendar"
          title={nextAfterPicked ? '' : 'Nothing in the next two weeks either'}
          actionLabel="Schedule a job"
          onaction={() => window.dispatchEvent(new CustomEvent('quickadd:job'))}
          secondaryLabel={showNextLabel || 'Open the calendar'}
          onsecondary={nextAfterPicked ? () => { pickedDay = nextAfterPicked.date; } : null}
          secondaryHref={nextAfterPicked ? '' : '#/calendar'}
        />
      {:else}
        <!-- Same day-empty, without the owner's verb. The one move a cleaner
             can actually make from here is to go look at another day, so that
             is the action — as a link, because it is a destination. -->
        <EmptyState
          kind="filtered"
          icon="calendar"
          title="Nothing scheduled {dayPhrase(pickedDay)}"
          hint={nextAfterPicked ? 'Nothing on your route this day.' : 'Nothing on your route in the next two weeks.'}
          actionLabel={showNextLabel || 'Open the calendar'}
          onaction={nextAfterPicked ? () => { pickedDay = nextAfterPicked.date; } : null}
          actionHref={nextAfterPicked ? '' : '#/calendar'}
        />
      {/if}
    {:else}
      <ol class="jobs timeline">
        {#each visibleDayJobs as j, i (j.id ?? `${j.date}-${j.time}-${i}`)}
          {@const c = clientById.get(j.clientId)}
          <li class="timeline-item">
            <span class="timeline-rail" aria-hidden="true">
              <span class="timeline-dot" class:dot-done={isJobDone(j)} class:dot-now={happeningNow && happeningNow.id === j.id}></span>
            </span>
            <div class="timeline-body">
              <JobRow job={j} client={c} onhold={(job) => holdRow(job, c)} />
            </div>
          </li>
        {/each}
      </ol>
    {/if}
  </Panel>

  <!-- ───────── Needs attention (insight rail) ─────────
       ONE open section, TWO bands, ONE row template — driven by `railBands`
       so the markup cannot drift from the count in the header (and neither
       can drift from the chip up in the hero: all three read the same sum).

         band rule ─────────────────────────── what kind of work these are
         [tone dot] [label] [fact · fact · fact] [count] [›]

       The row IS the link; the chevron is the affordance. Three zones, one
       elastic (the fact, which is also the only one that truncates), and a
       number column that now speaks one language on every line. See the
       block comment on `moneyRail` for what this replaced and why. -->
  <!-- Not on day one: "Nothing needs you" over a book with nothing in it is
       one of six ways the first Home said "nothing". -->
  {#if isAdmin && !dayOne}
    <section class="insight-rail" aria-label="Needs attention">
      <header class="rail-head">
        <span class="eyebrow">Needs attention</span>
        {#if insightCount > 0}
          <span class="phead-meta">{insightCount} open</span>
        {/if}
      </header>

      {#if insightCount === 0}
        <!-- A clean board is a RESULT, not a missing section — so the rail
             says so rather than collapsing to a bare heading. (This used to
             be revealed by a :has() rule, which meant an engine without
             :has() rendered a heading over nothing at all. The count is
             honest now, so the markup can just ask it.) -->
        <p class="rail-clear">
          <span class="rail-dot" data-tone="green" aria-hidden="true"></span>
          Nothing needs you — the board is clean.
        </p>
      {/if}

      {#each railBands as band (band.key)}
        <div class="rail-band">
          <div class="rail-rule">
            <span class="rail-rule-label">{band.label}</span>
            <span class="rail-rule-meta">{band.total}</span>
          </div>
          {#each band.rows as row (row.key)}
            <button class="rail-row" type="button" onclick={row.go} aria-label={row.aria}>
              <span class="rail-dot" data-tone={row.tone} aria-hidden="true"></span>
              <span class="rail-label">{row.label}</span>
              <span class="rail-fact"
                >{#each row.fact as s, si (si)}{#if si > 0}<span class="rail-sep">{' · '}</span>{/if}<span class="nw" class:dim={s.tone === 'dim'} class:hot={s.tone === 'hot'}>{s.t}</span>{/each}</span
              >
              <span class="rail-num">{row.count}</span>
              <span class="rail-chev" aria-hidden="true"><Icon name="arrow-right" size={13} /></span>
            </button>
          {/each}
        </div>
      {/each}
    </section>
  {/if}

  <!-- ───────── Outstanding invoices ─────────
       The AR punch list — open a row to log a payment.

       ADMIN ONLY, AND IT WASN'T. The guard read `isAdmin || length > 0`, and
       for a cleaner `invoices` is scopedInvoices() — every invoice belonging
       to a client they have worked for. So a contractor's front door carried a
       ledger of what the business is owed by the houses on their route, with
       names, ages and dollar figures, and rows that drill into the invoice. It
       is not their money, not their collection, and not their business. The
       legitimate version of this need — "somebody on today's route owes" — is
       already on the day sheet, scoped to today's stops, which is where a
       cleaner can actually do something with it. -->
  {#if isAdmin && !dayOne}
    <Panel span={6} class="dash-ar">
      {#snippet header()}
        <!-- Eyebrow → count → money: the same three parts the schedule panel
             and all four cockpit list panels carry. -->
        <div class="phead">
          <span class="eyebrow">Outstanding invoices</span>
          <h2 class="phead-title">{outstandingInvoices.length} open</h2>
        </div>
        {#if outstandingInvoices.length > 0}
          <span class="phead-meta">{money(outstandingTotal)}</span>
        {/if}
      {/snippet}

      {#if dataLoading && outstandingInvoices.length === 0}
        <ListSkeleton rows={3} cols={['24px', '1fr', '72px']} note="Loading the ledger" />
      {:else if outstandingInvoices.length === 0}
        <!-- A clean book is a real result, not a missing panel — so it takes
             the green dot and no CTA. Sibling to the day board's monument
             above: one page, one shout. -->
        <EmptyState
          kind="clear"
          icon="dollar"
          title="Nothing owed to you"
          hint="Anything finished but unpaid shows up here so it does not get forgotten."
        />
      {:else}
      <ul class="invoices">
        {#each arPreview as inv, i (`${inv.id ?? 'inv'}-${inv.date ?? ''}-${i}`)}
          {@const c = clientById.get(inv.clientId)}
          {@const job = inv.jobId ? jobById.get(inv.jobId) : null}
          {@const jobClient = job?.clientId ? clientById.get(job.clientId) : null}
          {@const invName = c?.name
            || jobClient?.name
            || inv.clientName
            || inv.to
            || 'Client'}
          {@const invAge = daysSince(inv.date)}
          <!-- Ledger row, not a card: aging reads as a dot in the leading
               zone (the rainbow initials avatar is gone — per-name colour is
               chroma with no meaning), the amount is the last data column in
               tabular figures, and a reserved chevron slot closes the row. -->
          <li class="invoice-row">
            <button class="invoice-row-btn" type="button" onclick={() => openInvoice(inv.id)} title="Open invoice #{inv.id}">
              <span
                class="inv-dot"
                data-age={!Number.isFinite(invAge) ? 'fresh' : invAge > 30 ? 'red' : invAge > 14 ? 'amber' : 'fresh'}
                aria-hidden="true"
              ></span>
              <span class="invoice-mid">
                <span class="invoice-name">{invName}</span>
                <span class="invoice-meta">
                  <span class="nw">#{inv.id} · {relativeDay(inv.date)}</span>
                  {#if Number.isFinite(invAge) && invAge > NET_DAYS}
                    <!-- Days past DUE, not days since issue: the aging dot above
                         ranks by issue age, but the word "overdue" must carry the
                         same number the customer's own invoice prints. -->
                    <span class="nw invoice-age">· {daysPastDue(inv.date)} {daysPastDue(inv.date) === 1 ? 'day' : 'days'} overdue</span>
                  {/if}
                  <!-- Did it go out / have they seen it (markInvoiceSent, shareViewed)? -->
                  <span class="nw">· {inv.viewedAt ? 'opened' : inv.sentAt ? 'sent' : 'not sent'}</span>
                </span>
              </span>
              <span class="invoice-amount">{moneyExact(invoiceDue(inv))}</span>
              <span class="invoice-chev" aria-hidden="true"><Icon name="arrow-right" size={13} /></span>
            </button>
          </li>
        {/each}
      </ul>
      <!-- The list proves what it is NOT showing. Same "Filtered · …" honesty
           the four cockpit footers carry: a preview must never read as the
           whole book. Admins get the drill; everyone gets the truth. -->
      {#if arTruncated}
        <!-- The panel is admin-gated now, so the old non-admin branch here
             (a bare total instead of the drill link) was unreachable. -->
        <div class="list-foot">
          <span class="foot-label">Showing {arPreview.length} of {outstandingInvoices.length}</span>
          <button type="button" class="see-all" onclick={openOwner}>
            See all unpaid <Icon name="arrow-right" size={12} />
          </button>
        </div>
      {/if}
      {/if}
    </Panel>
  {/if}

  <!-- ───────── Recent activity ─────────
       The latest done jobs, paid invoices and new leads (up to ten). Always
       rendered: a feed that disappears when quiet reads as a bug, not calm.
       Full width for a cleaner — it is the second and last panel on their
       page, and a half-width panel with six empty columns beside it is the
       shape of a layout that lost something, not one that was designed. -->
  {#if !(dayOne && isAdmin)}
  <Panel span={isAdmin ? 6 : 12} class="dash-activity">
    {#snippet header()}
      <!-- Honest count: this said "Latest 10 events" over a feed of three. -->
      <div class="phead">
        <span class="eyebrow">Recent activity</span>
        <h2 class="phead-title">{activity.length} event{activity.length === 1 ? '' : 's'}</h2>
      </div>
      {#if activity.length > 0}
        <span class="phead-meta">newest first</span>
      {/if}
    {/snippet}

    {#if dataLoading && activity.length === 0}
      <ListSkeleton rows={3} cols={['21px', '1fr', '62px']} note="Loading recent activity" />
    {:else if activity.length === 0}
      <!-- Name only what this viewer's feed can actually contain: a crew
           member gets their own completed jobs, and promising them payments
           and leads describes somebody else's page.
           `waiting`, not `first-run`, on every day but day one: a feed fills
           itself from work happening, not from a button on this panel — and a
           52px monument with no CTA under it is exactly the dead end the
           component's dev audit exists to catch. On day one there IS an
           honest offer, and it is the guide, not a record to create. -->
      {#if dayOne && isAdmin}
        <EmptyState
          kind={guide.present ? 'waiting' : 'first-run'}
          icon="clock"
          title="Nothing has happened yet"
          hint="Finished jobs, payments and new leads land here as they come in."
          actionLabel={guide.present ? '' : 'Show me around'}
          onaction={guide.present ? undefined : () => window.dispatchEvent(new CustomEvent('onboarding:open'))}
        />
      {:else}
        <EmptyState
          kind="waiting"
          icon="clock"
          title="Nothing has happened yet"
          hint={isAdmin
            ? 'Completed jobs, payments and new leads land here as they come in.'
            : 'Jobs land here as you mark them done.'}
        />
      {/if}
    {:else}
      <!-- System-event weight only: one line per event on a continuous
           timeline rail, the changed value in ink and everything else muted.
           These used to be bordered cards with tinted icon tiles, which gave
           "status changed" the same visual cost as the money above it. -->
      <ul class="activity-feed">
        {#each activity as ev, i (`${ev.kind}-${ev.j?.id ?? ev.i?.id ?? ev.q?.id ?? ev.l?.id ?? i}`)}
          <!-- Every row opens what it's about: the job, the invoice, the lead. -->
          <li><button type="button" class="activity-row" data-kind={ev.kind}
            onclick={() => ev.kind === 'job-done' ? openJob(ev.j.id) : ev.kind === 'inv-paid' ? openInvoice(ev.i.id) : ev.kind === 'quote-won' ? openQuote(ev.q.num ?? ev.q.id) : openLead(ev.l.id)}>
            <span class="activity-icon">
              {#if ev.kind === 'job-done'}<Icon name="check-circle" size={12} />{/if}
              {#if ev.kind === 'inv-paid'}<Icon name="dollar" size={12} />{/if}
              {#if ev.kind === 'quote-won'}<Icon name="quote" size={12} />{/if}
              {#if ev.kind === 'lead-new'}<Icon name="leads" size={12} />{/if}
            </span>
            <span class="activity-text">
              {#if ev.kind === 'job-done'}
                <!-- Who did the work (the job's crew), not who pressed Done —
                     the office often marks a crew member's job done. -->
                <strong>{ev.c?.name || 'Job'}</strong> {ev.j.cleaner ? 'done' : 'marked done'}
                <!-- On a one-person business "by Dana Northfield" names the
                     reader on every row — the work is the useful half. -->
                {#if ev.j.cleaner && cleanerOptions().length > 0}<span class="activity-dim nw">by {displayCleaner(ev.j.cleaner)}</span>
                {:else if ev.j.service}<span class="activity-dim">·&nbsp;{ev.j.service}</span>{/if}
              {/if}
              {#if ev.kind === 'inv-paid'}
                <strong>{ev.c?.name || 'Client'}</strong> paid invoice <span class="mono activity-dim">#{ev.i.id}</span>
              {/if}
              {#if ev.kind === 'quote-won'}
                <strong>{ev.c?.name || ev.q.clientName || ev.q.contactName || 'A customer'}</strong> accepted quote <span class="mono activity-dim">#{ev.q.num ?? ev.q.id}</span>
              {/if}
              {#if ev.kind === 'lead-new'}
                New lead from <strong>{ev.l.name || 'someone'}</strong>
                {#if ev.l.service}<span class="activity-dim">·&nbsp;{ev.l.service}</span>{/if}
              {/if}
            </span>
            <!-- Always rendered, even when empty, so amounts hold one column. -->
            <span class="activity-meta">
              <span class="activity-amount">
                <!-- A crew member's own pay, not the job's price: the same rule
                     as their job sheet and the calendar. -->
                {#if ev.kind === 'job-done' && ev.j.total}{isAdmin ? moneyExact(ev.j.total) : moneyExact(jobCut(ev.j))}{/if}
                {#if ev.kind === 'inv-paid' && ev.i.total}{moneyExact(invoiceDue(ev.i))}{/if}
                {#if ev.kind === 'quote-won'}{moneyExact(Number(ev.q.acceptedTotal) || quoteValue(ev.q))}{/if}
              </span>
              <span class="activity-ts">{timeAgo(ev.ts)}</span>
            </span>
          </button></li>
        {/each}
      </ul>
    {/if}
  </Panel>
  {/if}

</div>

<DaySheet date={pickedDay} bind:open={daySheetOpen} />
{#if isAdmin}<ChaseQueue bind:open={chaseOpen} />{/if}
{#if isAdmin}<NightBoard bind:open={nightOpen} />{/if}

<!-- The held row's menu — one for the board, filled by whichever row was held. -->
<ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Job actions" />

<style>
  /* Wrap hygiene — an atomic unit ("3 weeks ago", "2 on crew", "$1,390")
     never breaks mid-phrase; its CONTAINER wraps between units instead.
     Every .nw span is short (≤ ~180px) so it can't overflow a 375px column. */
  .nw { white-space: nowrap; }

  /* Schedule header actions — Day sheet (everyone) + Chase queue + Tomorrow (admin). */
  .phead-actions { display: inline-flex; gap: var(--s-2); margin-left: var(--s-3); }
  .phead-btn {
    padding: 5px 12px;
    min-height: 30px;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .phead-btn:hover { background: var(--fill-hover); color: var(--ink-0); }
  }
  /* The cleaner's one action. Accent FILL, not accent solid — this sits in a
     panel header next to a headline count, and a solid cobalt block there
     would outrank the number it belongs to. Same triple every primary-ish
     ghost in the app uses (see EmptyState's `.es-cta`). */
  .phead-btn-primary {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--cwc-cobalt-2);
  }
  @media (hover: hover) {
    .phead-btn-primary:hover {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-color: color-mix(in srgb, var(--accent) 55%, transparent);
      color: var(--cwc-cobalt-2);
    }
  }
  @media (max-width: 720px) {
    /* Phone: the action pair drops to its own full-width row (panel-head
       wraps) — two half-width 44px buttons instead of pills crushed beside
       the title. This is now the CLEANER's shape: one primary Day sheet
       button, full width, in the thumb's reach. */
    .phead-actions { margin-left: 0; width: 100%; display: flex; }
    .phead-btn { min-height: 44px; flex: 1 1 auto; }
    /* FOLD BUDGET (mobile-native §5.3): the sheets the quick-add FAB already
       carries leave the header on phone. Nothing is lost — the FAB is two
       thumb-taps away and closer to the hand than a header button ever is. */
    .phead-btn-fab { display: none; }
    /* What's left for an admin is a single sheet with no other entry point,
       so it stays a pill on the header line instead of inheriting the
       full-width row the (now absent) pair needed. */
    .phead-actions-thin { width: auto; margin-left: auto; }
    .phead-actions-thin .phead-btn { flex: 0 0 auto; padding: 0 var(--s-4); }
  }

  /* ───────── Command-band chips ─────────
     Only the LIVE hero bits keep styles here: the needs-action chip, the
     pacing delta, and the chart caption. (The old .hero-* / .ring-* CSS
     for the pre-deck markup is gone.) */
  /* Alert chip — opens the owner cockpit; only when threads are open.
     Neutral chrome; a single small amber dot is the semantic signal. */
  .hero-alert {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-1);
    /* --fill-rest, not --fill-hover: this is the RESTING wash on a chip
       nobody has touched, and the pair has to stay one notch apart or the
       hover step below has nothing to say. */
    /* A text control with a dot, not a pill: G3 bans the pill, and on a
       phone this sat as the one lozenge in a page of type. */
    background: transparent;
    border: none;
    padding: 4px 0;
    border-radius: var(--r-sm);
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .hero-alert:hover { color: var(--ink-0); text-decoration: underline; text-underline-offset: 3px; }
  }
  .hero-alert-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
  }

  /* Pacing line — muted text, tone in a 6px dot. No fill, no border: it sits
     on the baseline of a 58px figure and must not compete with it. */
  .hero-delta {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    letter-spacing: 0;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .hd-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4);
    flex: none;
  }
  .hero-delta.up   .hd-dot { background: var(--green); }
  .hero-delta.down .hd-dot { background: var(--red); }

  /* ───────── Panel header rhythm ─────────
     The same three parts on every section of every cockpit page: eyebrow
     (which view), title (the honest count), right-aligned meta (the money).
     Byte-for-byte the block Jobs / Invoices / Quotes / Leads carry. */
  /* .phead / .phead-title / .phead-meta are the GLOBAL panel-head block in
     app.css — eleven routes carried byte-drifted copies of it and this was
     one of them. Only the Dashboard-specific header ACTIONS stay local. */

  /* ───────── Needs-attention rail ─────────
     ONE open section in the right column, ruled by hairlines. Every entry is
     the same three-zone row so the whole rail reads as a single list rather
     than a stack of unrelated widgets. */
  .insight-rail {
    /* Sized by ITS OWN width, not the viewport: the rail is a 4-of-12 column
       on a wide desktop and a full-bleed block on a phone, and the row has to
       reflow on the measure it actually got. */
    container-type: inline-size;
    grid-column: span 4;
    display: flex;
    flex-direction: column;
    min-width: 0;
    /* Where the "need action" chip lands the page on a phone: a breath
       under the top bar, not flush against it. */
    scroll-margin-top: var(--s-4);
  }
  @media (max-width: 900px) {
    .insight-rail { grid-column: 1 / -1; }
  }
  .rail-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }

  /* ─── Band rule — the same idiom the chase queue's groups carry ───
     A quiet ink-3 caption over a hairline, with the band's subtotal on the
     right rail. This is what stops seven rows reading as seven of the same
     thing: it names the KIND of work below it, and its number is the sum of
     that band's rows (which in turn sum to the header, which matches the
     hero chip). Deliberately one type step and two ink steps below a row
     label, so the rule frames the rows instead of competing with them. */
  .rail-band { display: flex; flex-direction: column; min-width: 0; }
  .rail-band + .rail-band { margin-top: var(--s-5); }
  .rail-rule {
    display: flex;
    align-items: baseline;
    gap: var(--s-3);
    padding: var(--s-3) 0 var(--s-2);
    border-bottom: 1px solid var(--line);
  }
  .rail-rule-label {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rail-rule-meta {
    margin-left: auto;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* THE ROW — three zones and two rails.
       rail:  6px tone dot        (what kind of problem)
       zone1: label · fact        (what it is, on ONE line — the only elastic
                                   zone, and the only one that truncates)
       zone2: number             (how much / how many, tabular, right)
       rail:  20px chevron        (the CTA — the row IS the link)
     This replaced a two-line stack: six 52px rows with a label ABOVE a fact
     made the rail scan as twelve lines of unrelated text. One line each, the
     numbers on one right edge, and the whole rail reads in one sweep. */
  .rail-row {
    appearance: none;
    display: grid;
    grid-template-columns: 6px auto minmax(0, 1fr) auto 20px;
    grid-template-areas: "dot label fact num chev";
    align-items: center;
    gap: 0 var(--s-3);
    text-align: left;
    font: inherit;
    color: inherit;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    /* Bleed the hover fill past the section's text edge so the row lift reads
       as a full-bleed band, while the type stays on the column's left rule. */
    padding: var(--s-3) var(--s-2);
    margin: 0 calc(-1 * var(--s-2));
    width: calc(100% + 2 * var(--s-2));
    min-height: 46px;
    cursor: pointer;
    /* Square: a radius on a row that draws a bottom hairline bends the
       hairline's two ends up into the row, so every rule on the rail read as
       the bottom edge of a card. */
    border-radius: 0;
    transition: background var(--d-fast) var(--ease-out);
  }
  /* Only the very last row on the rail loses its rule — a band's final row
     keeps its hairline because the next band's rule sits below it. */
  .rail-band:last-child .rail-row:last-child { border-bottom: none; }
  @media (hover: hover) {
    .rail-row:hover { background: rgba(15, 23, 42, 0.048); }
    /* No hover nudge on the chevron — colour is the affordance. */
    .rail-row:hover .rail-chev { color: var(--ink-1); }
  }
  /* Same keyboard focus as every other cockpit row. */
  .rail-row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    background: rgba(15, 23, 42, 0.048);
  }

  /* Semantic tone lives here and nowhere else on the row. */
  .rail-dot {
    grid-area: dot;
    width: 6px; height: 6px; border-radius: 50%;
    justify-self: center;
    background: var(--ink-4);
  }
  .rail-dot[data-tone="red"]    { background: var(--red); }
  .rail-dot[data-tone="amber"]  { background: var(--amber); }
  .rail-dot[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }
  .rail-dot[data-tone="green"]  { background: var(--green); }

  .rail-label {
    grid-area: label;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: 0;
    white-space: nowrap;
  }
  .rail-fact {
    grid-area: fact;
    display: block;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .rail-fact .dim { color: var(--ink-3); }
  /* Ink, not red: the row's dot already carries the tone (G3). Weight marks
     the fact that earned the dot. */
  .rail-fact .hot { color: var(--ink-1); font-weight: 600; }
  /* ONE separator, owned by the row template. Every fact is a ·-joined list
     of atomic nowrap segments, so a row cannot invent its own punctuation and
     cannot break mid-phrase — the six hand-written facts each carried their
     own inline dim-dot span and had drifted apart. */
  .rail-sep { color: var(--ink-4); }

  /* The number column — ink, 600, tabular, right-aligned. It is a COUNT on
     every row now (it used to alternate money and counts down the same slot),
     so a 2ch floor is enough to put single and double digits on one place
     value without the money-column min-widths the ledger panels need. */
  /* A count, one step below the label it counts: at --t-md/ink-0 the six
     numbers were the loudest type on the rail and read as six scores. */
  .rail-num {
    grid-area: num;
    font-size: var(--t-base);
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    min-width: 2ch;
    text-align: right;
    justify-self: end;
  }
  .rail-chev {
    grid-area: chev;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    color: var(--ink-4);
    transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }

  /* Narrow rail (a squeezed 4-col track, or a phone): the fact drops to its
     own line under the label rather than truncating to three characters. The
     dot and chevron rails span both rows, so the three-zone reading survives. */
  @container (max-width: 430px) {
    .rail-row {
      grid-template-columns: 6px minmax(0, 1fr) auto 20px;
      grid-template-areas:
        "dot label num  chev"
        "dot fact  fact chev";
      row-gap: 3px;
      min-height: 52px;
    }
  }

  /* All-clear line. Rendered by the MARKUP now (`{#if insightCount === 0}`),
     not revealed by a :has() selector — the count is honest by construction,
     so the condition belongs where the condition is known. The old rule also
     meant an engine without :has() showed a bare heading over nothing. */
  .rail-clear {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-4) var(--s-2);
    font-size: var(--t-sm);
    color: var(--ink-3);
  }

  /* ───────── Lists ───────── */
  .jobs, .invoices, .activity-feed {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
  }

  /* Week strip embedded in the schedule panel. */
  /* The picker and its forecast line end on one hairline; the list starts
     under it. */
  .schedule-week { margin-bottom: 0; border-bottom: 1px solid var(--line); }

  /* ───────── Today's list ─────────
     A plain list: JobRow lines split by hairlines. It used to hang off a
     timeline — a 1px connector down an 18px rail with a hollow 9px ring per
     job, filled green when done. The ring said nothing the row's own status
     word doesn't ("Done"), the connector is the rail G3 names ("including
     one that calls itself structure"), and on a phone the rail column cost
     18px of every row's 343. What survives is the one mark that is news: a
     6px accent dot, hung in the gutter beside the job happening NOW. */
  .timeline { gap: 0; --dot-y: 26px; }
  .timeline-item { position: relative; }
  .timeline-rail { position: absolute; left: -11px; top: 0; bottom: 0; width: 6px; pointer-events: none; }
  .timeline-dot { display: none; }
  /* Under 960 (phone and tablet, where .main's side padding is 16px) the
     rail's gutter IS the screen margin, so the now-dot hung a few pixels
     from the glass as a stray mark. The hero's live line already names the
     job in progress. */
  @media (max-width: 960px) { .timeline-rail { display: none; } }
  .timeline-dot.dot-now {
    display: block;
    position: absolute;
    left: 0;
    top: var(--dot-y);
    transform: translateY(-50%);
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  .timeline-body { min-width: 0; padding: 4px 0; }
  .timeline-item + .timeline-item > .timeline-body { border-top: 1px solid var(--line); }

  /* ───────── Invoice rows — bank-statement discipline ─────────
     Hairlines only, no per-row box. Same three-zone anatomy as every other
     row on this page, with the amount as the terminal data column. */
  .invoices { gap: 0; }
  .invoice-row { border-bottom: 1px solid var(--line); }
  .invoice-row:last-child { border-bottom: none; }
  .invoice-row-btn {
    appearance: none;
    display: grid;
    grid-template-columns: 10px minmax(0, 1fr) auto 18px;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-2);
    margin: 0 calc(-1 * var(--s-2));
    width: calc(100% + 2 * var(--s-2));
    min-height: 52px;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .invoice-row-btn:hover { background: rgba(15, 23, 42, 0.048); }
    .invoice-row-btn:hover .invoice-chev { color: var(--ink-2); }
  }
  .invoice-row-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    background: rgba(15, 23, 42, 0.048);
  }
  /* Aging as a dot: 30d+ red, 14d+ amber, otherwise a neutral marker so the
     leading column never goes empty and the names stay on one left edge. */
  .inv-dot {
    width: 6px; height: 6px; border-radius: 50%;
    justify-self: center;
    background: var(--ink-4);
  }
  .inv-dot[data-age="amber"] { background: var(--amber); }
  .inv-dot[data-age="red"]   { background: var(--red); }

  /* Comfortable tier: the AR punch list sits in a 6-col panel and is READ,
     not scanned past — so the name gets body size while the narrow 4-col
     rail above stays compact. Density is a per-region decision. */
  .invoice-mid { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .invoice-name {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .invoice-meta {
    display: flex;
    align-items: center;
    /* Each part opens with its own "· ", so the gap is one word-space —
       7px read as "Today  · opened". */
    gap: 0.3em;
    min-width: 0;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
  }
  .invoice-age { color: var(--ink-2); }
  /* THE money column — identical on every list in the cockpit: ink-first,
     600, tabular, -0.02em, right-aligned on the same 84px rail. */
  .invoice-amount {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    letter-spacing: -0.02em;
    min-width: 84px;
    text-align: right;
    white-space: nowrap;
    justify-self: end;
  }
  .invoice-chev {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    color: var(--ink-4);
    transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }

  /* ─── Footer aggregate — .list-foot / .foot-label are the global cockpit
     block in app.css; a preview list proves what it is NOT showing at the
     same weight as the four list routes. Only the drill link is local. ─── */
  .see-all {
    appearance: none;
    background: transparent;
    border: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0;
    font: inherit;
    font-size: var(--t-xs);
    color: var(--cwc-cobalt-2);
    font-weight: 600;
    white-space: nowrap;
    flex-shrink: 0;
    transition: color var(--d-fast) var(--ease-out);
  }
  /* Ink, not motion: the gap used to grow 6px -> 10px on hover, which slid
     the chevron out from under the cursor that had just arrived on it. */
  @media (hover: hover) {
    .see-all:hover { color: var(--ink-0); }
  }

  /* ───────── Activity feed — a list, not a card stack ─────────
     One line per event: its glyph, what changed (ink), the value, and when
     (muted). A hairline spine used to thread the glyphs together — the same
     connector the job lifecycle dropped; order already says "timeline". */
  .activity-feed {
    gap: 0;
    position: relative;
  }
  .activity-row {
    display: grid;
    grid-template-columns: 21px minmax(0, 1fr) auto auto;
    gap: var(--s-3);
    align-items: center;
    min-height: 34px;
    padding: 3px 6px;
    margin: 0 -6px;
    width: calc(100% + 12px);
    appearance: none; background: none; border: 0; border-radius: var(--r-sm);
    font: inherit; color: inherit; text-align: left; cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) { .activity-row:hover { background: rgba(15, 23, 42, 0.042); } }
  .activity-row:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
  .activity-icon {
    position: relative;
    z-index: 1;
    width: 21px; height: 21px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    /* Canvas fill, not a tinted tile. The glyph's shape says what kind of
       event it is; it is not coloured green or cobalt to say it again. */
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    color: var(--ink-3);
  }
  .activity-text {
    font-size: var(--t-sm);
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .activity-text strong { color: var(--ink-0); font-weight: 600; }
  /* No margin: the markup already puts a word-space before every dim part,
     and the two together read "accepted quote  #1001". */
  .activity-dim { color: var(--ink-3); }
  /* Ink-first money, tabular, holding its own column even when empty. */
  .activity-amount {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    text-align: right;
    min-width: 62px;
  }
  /* Amount and time: two columns on a wide screen, one right-hand stack on
     a phone (amount over time), so the time never costs a line of its own. */
  .activity-meta { display: contents; }
  .activity-ts {
    font-size: var(--t-xs);
    color: var(--ink-4);
    font-weight: 500;
    letter-spacing: 0;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    text-align: right;
    min-width: 54px;
  }

  /* ═══════════ EMPTY ═══════════
     Deleted. This page carried the fullest hand-rolled copy of
     `lib/EmptyState.svelte` — mark-less block, primary + ghost CTA pair, and
     its own <=720px stacking rule — reimplemented in three places with a
     hardcoded rgba(5, 150, 105,0.18) hover literal instead of a token. All
     three now render the component, which brings the live region, the kind
     weighting, the 44px touch floor and the <420px CTA stack with it. */

  /* ═══════════ LOADING ═══════════
     Deleted. A list that is still loading must not render the empty state —
     "nothing scheduled" over a board that simply hasn't arrived is the one
     lie a dispatch surface can't afford — but the SHAPE of that wait is
     lib/ListSkeleton.svelte's job now, on the app's one opacity pulse, with
     its own live status line. Three panels here hand it their column tracks
     and stop re-declaring the bars. */

  /* ═══════════ PHONE FOLD BUDGET (mobile-native §5.3) ═══════════
     Desktop reading order is hero → four headline numbers → today's board,
     because on a 1440px canvas all three are above the fold at once. On a
     375×667 phone they are not: the band + the metric quartet ate the whole
     first screen, so the ONE thing this page exists to answer — "what is on
     the board today" — started below the fold every morning.

     Under 720px the schedule moves directly beneath the hero money row and
     the quartet demotes below it. Nothing is added, removed or restyled;
     only the stacking order changes, and only where the bento is already a
     single column. `order` is set on EVERY child (a child left at the
     default 0 would jump ahead of order:1), which also means this block is
     the one place the phone reading order is written down.

     The three <Panel>s are addressed through the class prop Panel already
     exposes (Panel.svelte:20, 49) — :global() because the class lands on
     the child component's root, outside this file's scope hash. */
  @media (max-width: 720px) {
    .command-band            { order: 1; }  /* the money                     */
    :global(.dash-schedule)  { order: 2; }  /* today's board — the answer    */
    .cmd-metrics             { order: 3; }  /* context for the two above     */
    .insight-rail            { order: 4; }  /* what needs you (admin)        */
    :global(.dash-ar)        { order: 5; }  /* the ledger (admin)            */
    :global(.dash-activity)  { order: 6; }  /* the feed                      */
  }

  /* ───────── Responsive ─────────
     The .bento grid itself collapses to one column < 900px (app.css). */
  @media (max-width: 720px) {
    /* 375px: the timestamp drops under the event text so the sentence keeps
       a readable measure; the amount holds its right edge. */
    .activity-row {
      grid-template-columns: 19px minmax(0, 1fr) auto;
      gap: var(--s-2);
      align-items: start;
      padding: var(--s-2) 6px;
    }
    .activity-icon { width: 19px; height: 19px; margin-top: 1px; }
    .activity-text { white-space: normal; overflow: visible; text-overflow: clip; line-height: 1.4; }
    .activity-meta { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
    .activity-amount { min-width: 0; }
    .activity-ts { min-width: 0; }
    .timeline { --dot-y: 24px; }

    /* The invoice row keeps three zones on a phone; the meta does the
       truncating. (The insight rail reflows on its own container measure —
       see the @container rule above — so it is deliberately not touched here.) */
    .invoice-row-btn { grid-template-columns: 8px minmax(0, 1fr) auto 20px; gap: var(--s-2); min-height: 56px; }
    .invoice-amount { min-width: 0; }
    /* (Empty-state CTA stacking used to live here. EmptyState owns it now,
       at <=420px, which is the width where two pills actually wrap.) */
  }
  /* Touch devices: pad the hit area of the small inline controls (alert
     chip, live/next link, see-all) without inflating their visual size. */
  @media (hover: none), (any-pointer: coarse) {
    .hero-alert, .sub-live, .see-all { position: relative; }
    .hero-alert::after, .sub-live::after, .see-all::after {
      content: '';
      position: absolute;
      inset: -10px;
    }
  }

  /* ─── COMMAND DECK — unboxed page opener ─── */
  .command-band {
    grid-column: 1 / -1;
    display: flex;
    align-items: flex-end;
    gap: var(--s-7);
    padding: var(--s-4) var(--s-2) var(--s-6);
    border-bottom: 1px solid var(--panel-line);
    position: relative;
    min-width: 0;
    /* CARBON: clean type directly on the pure canvas. No bloom. */
    background: none;
  }
  /* ~34% of the band — the hero cell against a two-thirds day ledger, so
     the number and its own week read as one 5/7 instrument. */
  .cb-main {
    flex: 0 1 clamp(320px, 34%, 520px);
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  /* The row wraps at every width: when the greeting and the alert chip do
     not both fit the hero cell (a 1366 laptop gives it ~350px, and "Good
     morning, Sam · Tuesday, September 15" alone is 266), the chip drops
     whole onto its own line. It used to stay put and the DATE was what got
     cut — "Tuesday, Septemb…" in the first line of the app. */
  .cb-eyebrow-row { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-4); margin-bottom: var(--s-6); min-width: 0; }
  /* Wrap discipline on the greeting itself: "Good evening, Sam · Saturday,
     August 1" was breaking MID-PHRASE into three lines at ~800-1100px
     (seen rendered: "Good / evening, / Sam ·"). A greeting that can't fit
     truncates on a rail; it never fractures. The ≤720 rule below still lets
     the ROW wrap so the alert chip drops whole onto its own line. */
  .cb-eyebrow-row .eyebrow {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The metric's label — this is what the big number IS. 12.5px, ink-3. */
  .cb-label {
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    line-height: 1;
    margin: 0 0 var(--s-3);
  }
  .cb-money-row { display: flex; align-items: baseline; gap: var(--s-4); flex-wrap: wrap; row-gap: var(--s-2); }
  .cb-money {
    font-family: var(--font-display);
    font-size: var(--t-hero);
    font-weight: 600;
    letter-spacing: -0.045em;
    line-height: 0.95;
    /* Ink, not gold — the size is the emphasis; the gold hairline under the
       band is the only metal on this hero. */
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  /* The named-state voice of the hero slot ("Nothing booked", "Day off",
     "Checking the board…") — same display family, stepped down in size and
     ink so a named silence never shouts like a reading. Double-class so it
     also outranks the 720px .cb-money size override below. */
  .cb-money.cb-money-state {
    font-size: clamp(26px, 3.4vw, 34px);
    letter-spacing: -0.02em;
    color: var(--ink-2);
  }
  /* Same sub-line treatment as .cmd-sub on the four cockpit bands. */
  .cb-sub {
    color: var(--ink-2);
    font-size: var(--t-sm);
    font-weight: 500;
    max-width: 56ch;
    font-variant-numeric: tabular-nums;
    margin: var(--s-3) 0 0;
    line-height: 1.5;
  }
  /* Inline live/next signal — replaces the old hero-pulse card. */
  .sub-live {
    appearance: none; background: none; border: none; padding: 0;
    font: inherit; font-size: var(--t-sm); font-weight: 600;
    color: var(--ink-1);
    cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
    vertical-align: baseline;
  }
  @media (hover: hover) {
    .sub-live:hover { color: var(--cwc-cobalt-2); text-decoration: underline; text-underline-offset: 3px; }
  }
  /* The live/next job takes its own line at every width: inline, the day
     line wrapped and left a "·" hanging at the end of a row — on a phone,
     and in the desktop hero's narrow column too. */
  .sub-pulse { display: flex; width: fit-content; margin-top: 6px; }
  /* Its own row at every width: a state to clear, not part of the day line. */
  .sub-behind { display: flex; width: fit-content; margin-bottom: 6px; text-align: left; }
  /* Work left behind: amber dot, ink words — a state to clear, not an alarm. */
  .sub-live .behind-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber);
    flex: none;
  }
  /* Same cobalt as the timeline's "now" dot — one vocabulary for "this is
     where you are right now", flat (no halo). */
  .sub-live .pulse-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--cwc-cobalt-2);
    flex: none;
  }
  /* The day ledger is not a second widget — it is the hero number's own
     history. So it carries no card and sits flush beside the figure,
     separated by the single hairline that makes the band read as one
     instrument. */
  .cb-side {
    display: flex;
    align-items: stretch;
    gap: var(--s-5);
    flex: 1 1 auto;
    min-width: 0;
    padding-left: var(--s-7);
    border-left: 1px solid var(--line);
  }
  .cb-week {
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
    flex: 1 1 auto;
    min-width: 0;
  }
  /* Caption row — the instrument's name on the left, its arithmetic on the
     right: week-over-week pacing (dot + muted text, same voice as the
     hero's own delta) and the window's exact total. */
  .week-cap {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-4);
    min-width: 0;
  }
  .week-cap-label {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .week-cap-meta {
    display: inline-flex;
    align-items: baseline;
    gap: var(--s-4);
    min-width: 0;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* THE CELLS — seven equal tracks split by hairlines, each a tiny ledger
     line: day (ink-3, today in cobalt) → dollars (ink-first, tabular) →
     one 4px dot per job. Static: nothing here navigates, so nothing here
     hovers — the WeekStrip in the schedule panel is where days are picked. */
  .week-cells {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    min-height: 76px;
  }
  .week-cell {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 6px;
    min-width: 0;
    padding: var(--s-2) var(--s-3);
  }
  .week-cell:first-child { padding-left: 0; }
  .week-cell + .week-cell { border-left: 1px solid var(--line); }
  .wc-day {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Today is the one cobalt word on the ledger — the same "you are here"
     vocabulary as the timeline's now-dot. */
  .week-cell.is-today .wc-day { color: var(--ink-0); }
  .wc-amt {
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* A zero is not a reading: quiet days ("—") and unpriced days ("$0"
     under real job dots) both step down to the faintest ink. */
  .wc-amt.zero { color: var(--ink-4); font-weight: 500; }
  /* Desktop reads the exact dollars; the compact twin is dark until 720px
     (see the phone block below). Only one of the pair is ever painted, so
     the cell never measures both. */
  .wc-short { display: none; }
  /* The no-week slot — one quiet line where the cells would be, held at
     their footprint so the band keeps its shape. */
  .trend-empty {
    display: flex;
    align-items: center;
    min-height: 76px;
    margin: 0;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
  }
  @media (max-width: 1100px) {
    .command-band { flex-direction: column; align-items: stretch; }
    /* Stacked: the side-by-side measure is meaningless now — full width. */
    .cb-main { flex: 0 0 auto; }
    /* The dividing hairline rotates with the layout: vertical rule becomes
       a horizontal one so hero and ledger stay one instrument, not two. */
    .cb-side {
      justify-content: space-between;
      width: 100%;
      padding-left: 0;
      padding-top: var(--s-5);
      border-left: none;
      border-top: 1px solid var(--line);
    }
    .cb-week { width: 100%; max-width: none; }
  }
  @media (max-width: 720px) {
    /* Phone-first hero: tighter band, wrapped chip rows, and the money
       stepped down from the 58px desktop display size so it never crowds
       a 375px column. */
    .command-band { padding: var(--s-3) 0 var(--s-5); gap: var(--s-5); }
    .cb-eyebrow-row { flex-wrap: wrap; row-gap: var(--s-2); margin-bottom: var(--s-5); }
    .cb-money { font-size: clamp(34px, 11vw, 46px); letter-spacing: -0.03em; }
    /* Seven cells over ~375px. Measured budget at the narrowest supported
       glass: 375 viewport − 32 (.main's 2×--s-4 phone gutter) = 343px of
       canvas (the band runs 0 horizontal padding here). Minus six 1px
       hairlines and 7×8px of cell inset (less the first cell's suppressed
       left) = ~40px of type width per cell. Everything below is sized to
       fit inside that 40px rather than ellipsize into it:
         · amount → the compact form, "$13k" ≈ 24px / "$1.4k" ≈ 31px
         · "Today" at 11px ≈ 27px (the longest label)
         · five 3px dots + four 2px gaps + "+N" ≈ 35px
       The caption row wraps between its two facts, never mid-phrase. */
    .week-cell { padding: var(--s-2) 4px; }
    .wc-amt { font-size: var(--t-xs); }
    /* The CSS-swapped figure — see the markup note on .wc-amt. */
    .wc-full  { display: none; }
    .wc-short { display: inline; }
    /* Dot row tightening now lives in JobDots' own phone block. */
    .week-cap { flex-wrap: wrap; row-gap: var(--s-2); }
    /* PHONE: the past-seven-days ledger leaves the front door. It is a look
       BACK, and it sat between the morning's money and the morning's board —
       the one thing a phone opened at 6:45am is for — pushing the schedule
       below the fold. Its summary survives as the hero's pacing line (vs the
       7-day average); the full ledger is still here on a wider screen. */
    .cb-side { display: none; }
  }

  /* ═══════════ THE METRIC QUARTET ═══════════
     Byte-for-byte the instrument Jobs / Invoices / Quotes / Leads carry: four
     numbers as ONE hairline-divided open row on the canvas, not a bordered
     card of four tiles. It used to be `.kpi-strip` — a boxed, shadowed
     surface with a hand-forced 28px value — which meant the front door's stat
     row was the only one in the app that didn't match the other four.
     No hand-set value size here either: Metric's own container queries size
     the number to the track it got, so a 4-up row on Dashboard and a 4-up row
     on Jobs render at exactly the same size. */
  /* The quartet itself — grid, cells, hairline separators and the 1240/560
     steps — is the GLOBAL cockpit block in app.css, byte-for-byte the
     instrument Jobs / Invoices / Quotes / Leads carry. Two rules stay here
     because they are this page's, not the vocabulary's: the row lives inside
     the bento grid, so it needs a min-width floor; and none of these four
     cells navigates anywhere, so none of them takes the hand. */
  .cmd-metrics { min-width: 0; }
  /* The crew's week pair: two tiles, two columns, at every width. */
  .cmd-metrics-pair { grid-template-columns: 1fr 1fr; }
  .cmd-metric-static { cursor: default; }
  @media (max-width: 560px) {
    .cmd-metric { padding: var(--s-2) var(--s-3); }
  }

  /* DAY ONE: the schedule panel is the one start on the page — its header
     ("Today's schedule · Nothing booked") said the hero's line again. */
  :global(.dash-first .panel-head) { display: none !important; }
  .tell-door { display: flex; align-items: center; gap: 12px; width: 100%; appearance: none; text-align: left; font: inherit; cursor: pointer; border: 1px solid var(--line-2); border-radius: var(--r-xl); background: var(--bg-1); box-shadow: var(--panel-edge); padding: 0 18px; min-height: 56px; transition: border-color .15s; }
  .tell-door:hover { border-color: var(--accent-edge); }
  .tell-door:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .tell-door-i { flex: none; display: inline-flex; color: var(--accent-2); }
  .tell-door-q { flex: 1; min-width: 0; color: var(--ink-2); font-size: var(--t-md); }
  .tell-door-h { color: var(--ink-3); font-size: var(--t-xs); }
  @media (max-width: 640px) { .tell-door-h { display: none; } }
</style>
