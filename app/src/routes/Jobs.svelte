<script>
  import { store, scopedJobs, canManage, backfillCashCollectors, bulkUpdateJobs, bulkPatchJobs, updateJob, viewerName, cleanerOptions } from '../lib/store.svelte.js';
  const hasCrew = $derived(cleanerOptions().length > 0);
  import { mapsUrl, directionsUrl } from '../lib/maps.js';
  import ActionMenu from '../lib/ActionMenu.svelte';
  import { actionFailed } from '../lib/firestore.js';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  import { money, fmtTime, todayISO, relativeDay, displayCleaner, colorFor, initials, isoOffsetDays, clockTime } from '../lib/format.js';
  import { displayName } from '../lib/people.js';
  import { salesAttribution, isJobDone, isJobPaid, normCleaner, isSalesPerson, jobCut } from '../lib/pay.js';
  import { phoneMatches, normalizePhone } from '../lib/comms.svelte.js';
  import { rowSwipe, longPress } from '../lib/comms/ui.js';
  import { searchRecords } from '../lib/search.js';
  import { toast } from '../lib/toast.svelte.js';

  // Manager view (admin + sales) sees all jobs; cleaners see their own.
  // Filters contractor sub-jobs out — Dazzle/Northern work lives on
  // /contractors as financial-only tracking, not CWC dispatch. Without
  // this filter the residential list gets cluttered with houses Sam
  // doesn't dispatch directly.
  const visibleJobs = $derived(
    (canManage() ? store.jobs : scopedJobs()).filter(j => !j.contractorId)
  );
  import Icon from '../lib/Icon.svelte';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import ListSkeleton from '../lib/ListSkeleton.svelte';
  import CrewKnows from '../lib/CrewKnows.svelte';
  import StatusPill from '../lib/StatusPill.svelte';
  // `drills` is read, not only written: the row whose drill is open stays
  // marked (see `.is-open` in the stylesheet).
  // `lastOpened` = the row whose drill you just closed; see its contract in
  // drills.svelte.js. Paints as `.is-seen` so the eye finds its place again.
  import { drills, lastOpened, openJob } from '../lib/drills.svelte.js';
  import { recall, rememberAll } from '../lib/viewMemory.js';

  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // Search, lane and crew filter survive leaving the page (lib/viewMemory.js).
  // Bulk `selected` and the busy flags are NOT remembered — see that file's
  // "what must not be remembered" list for why.
  //
  // PRECEDENCE: `?filter=orphans` still wins. applyHashFilter() runs on mount
  // and on every hashchange, AFTER this declaration, so a link that names a
  // lane overrides the remembered one — which is what following a link means.
  // Memory is the default, never an override.
  let q = $state(recall('jobs', 'q', ''));
  // upcoming | today | done | unpaid | orphans | review | all
  // 'review' = jobs where the sales channel is ambiguous (bare 'ian' with
  //            no -online/-direct suffix) OR cash-paid with no cashCollector.
  //            This is the Ian/Sam audit lane — fix these and the crew payout
  //            math snaps back to the legacy numbers.
  let filter = $state(recall('jobs', 'filter', 'upcoming'));
  let cleanerFilter = $state(recall('jobs', 'cleanerFilter', 'all'));
  $effect(() => { rememberAll('jobs', { q, filter, cleanerFilter }); });

  // Pick up ?filter=orphans (linked from Crew callout) on mount + hash change.
  const FILTER_KEYS = ['upcoming', 'today', 'inflight', 'notdone', 'done', 'unpaid', 'orphans', 'review', 'all'];
  // A job on an earlier day (the last 30) that was never marked done or
  // called off: unrecorded work — no invoice, no pay. Upcoming hides it
  // (it isn't ahead), Done hides it (it isn't done), so it had nowhere to be.
  function notMarkedDone(j) {
    const d = j.date || '';
    if (!d || d >= today || d < notDoneFrom || isJobDone(j)) return false;
    return !['cancelled', 'canceled', 'skipped'].includes(String(j.status || '').toLowerCase());
  }
  function applyHashFilter() {
    const hash = (typeof location !== 'undefined' ? location.hash : '') || '';
    const qs = hash.split('?')[1] || '';
    const f = new URLSearchParams(qs).get('filter');
    if (FILTER_KEYS.includes(f)) filter = f;
  }

  // ─── WHERE A JOB ACTUALLY IS, RIGHT NOW ───────────────────────────────
  // The status pill says what the job was BOOKED as. It cannot say whether
  // somebody is standing in that driveway — so for the whole length of a
  // clean, a crew already on site rendered exactly like a job nobody had left
  // for. Reads only the stamps the field ladder writes (omwJob / arriveAtJob /
  // startJob). No stamp, no claim.
  function jobStage(j) {
    if (isJobDone(j)) return null;
    if (j?.startedAt) return { label: 'Working',    at: j.startedAt };
    if (j?.arrivedAt) return { label: 'On site',    at: j.arrivedAt };
    if (j?.omwAt)     return { label: 'On the way', at: j.omwAt,
                               eta: j.omwEta && j.omwEta !== 'now' ? j.omwEta : '' };
    return null;
  }
  function stampOf(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return clockTime(d);
  }
  // A job someone STARTED on a day that has already passed never got closed
  // out. It is the one way a job silently gets stuck in this whole loop: the
  // crew was on site, the work almost certainly happened, and nothing has
  // been invoiced because "done" was never tapped. It falls out of the Done
  // count, out of AR, and out of everyone's pay — and until now no surface in
  // the app said a word about it.
  function isStuck(j) {
    return !!jobStage(j) && !!j?.date && j.date < today;
  }
  // Apply on mount + on hash change, and tear the listener down on unmount.
  // Previously this added a permanent hashchange handler with no cleanup, so
  // every visit to /jobs leaked another listener firing on a dead component.
  $effect(() => {
    applyHashFilter();
    window.addEventListener('hashchange', applyHashFilter);
    return () => window.removeEventListener('hashchange', applyHashFilter);
  });

  const today = $derived(todayISO());
  const notDoneFrom = $derived.by(() => {
    const d = new Date(today + 'T12:00:00');
    d.setDate(d.getDate() - 30);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  });

  // Crew filter pills — normalize so 'Duk'/'duk'/'DUK' all collapse into the
  // canonical name (the first capitalized form we see for each key). Without
  // this, the page used to show "Duk" and "duk" as separate pills.
  const cleaners = $derived.by(() => {
    const byKey = new Map();        // normCleaner key → first-seen display name
    for (const j of visibleJobs) {
      if (!j.cleaner) continue;
      const k = normCleaner(j.cleaner);
      if (!k) continue;
      if (!byKey.has(k)) {
        // The roster's own spelling ("Robin Test"), not the key capitalised
        // once ("Robin test") — matches the Crew page.
        byKey.set(k, displayName(k) || displayCleaner(k));
      }
    }
    return ['all', ...Array.from(byKey.values()).sort()];
  });
  // Cleaner names only (drop the 'all' sentinel) for the bulk-assign menu.
  const cleanerNames = $derived(cleaners.filter(c => c !== 'all'));

  // ─── Bulk select (dispatch multi-edit) ───────────────────────────────
  // Sam picks several jobs and assigns a cleaner / confirms them in one shot.
  // A single atomic write via bulkUpdateJobs — the dispatcher's time-saver.
  let selected = $state(new Set());
  // TOUCH SELECTS ON PURPOSE. A mouse finds each row's checkbox on hover; a
  // finger has no hover, so every row on a phone carried a permanent empty
  // 22px box in its left gutter — twenty-five hollow squares down the board
  // that read as broken controls, for a bulk edit done a few times a week.
  // On touch the boxes now appear when the operator taps Select (Mail's
  // pattern), and stay while anything is ticked.
  let selecting = $state(false);

  // ─── Row swipe (touch only) ─────────────────────────────────────────────
  // The Comms inbox has had iOS row swipes for a month; the job list, where
  // Sam spends the evening confirming tomorrow, made him open every job to
  // flip one field. Now:
  //   drag RIGHT → Confirm (a booked job that isn't done). A full swipe
  //                commits it, with Undo on the toast. Manager only.
  //   drag LEFT  → Call and Map, the two things a crew lead does from a row.
  //                A full swipe left does nothing but close: a gesture that
  //                can place a phone call by accident is not a shortcut.
  // Nothing here contacts a customer — Call hands the number to the phone's
  // own dialler, which asks first. The shared rowSwipe (comms/ui.js) owns the
  // physics, the scroll lock and the tap swallow; this file only supplies the
  // zones. Selection mode owns the rows while it is up, so swiping stands down.
  let swipeOn = $state(false);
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
  const swipeReady = $derived(swipeOn && !selecting && selected.size === 0);
  const mapsHref = (address) => mapsUrl(address);

  // ─── Hold a row for its menu (touch) ─── the phone's other row gesture.
  // The swipe trays carry the two-second verbs; the menu carries the rest
  // of what a row can do without opening it, in words: Open, Confirm, Call,
  // Text, Directions, Copy address. One headless ActionMenu serves the whole
  // list; the held job is what fills it.
  let ctxJob = $state(null);
  let ctxMenu = $state(null);
  const ctxItems = $derived.by(() => {
    const j = ctxJob;
    if (!j) return [];
    const c = clientById.get(j.clientId);
    const who = c?.name || j.clientName || 'the client';
    const e164 = normalizePhone(c?.phone || '');
    const addr = (j.address || c?.address || '').trim();
    const out = [{ key: 'open', label: 'Open job', icon: 'external', onclick: () => openJob(j.id) }];
    if (canManage() && !isJobDone(j) && j.status !== 'confirmed') {
      out.push({ key: 'confirm', label: 'Confirm', icon: 'check', onclick: () => swipeConfirm(j) });
    }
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
  function holdRow(j) { ctxJob = j; ctxMenu?.show(); }

  let swipeConfirming = null;
  async function swipeConfirm(j) {
    if (!canManage() || swipeConfirming != null) return;
    const live = store.jobs.find(x => x.id === j.id);
    if (!live || live.status === 'confirmed' || isJobDone(live)) return;
    const prev = { status: live.status || 'scheduled', confirmedAt: live.confirmedAt ?? null, confirmedBy: live.confirmedBy ?? null };
    swipeConfirming = j.id;
    try {
      await updateJob(j.id, { status: 'confirmed', confirmedAt: new Date().toISOString(), confirmedBy: viewerName() });
      const who = clientById.get(live.clientId)?.name || live.clientName || 'job';
      toast.undo('Confirmed · ' + who, () => updateJob(j.id, prev), { undoVerb: 'unconfirm it' });
    } catch (e) { toast.error(actionFailed('confirm that job', e)); }
    finally { swipeConfirming = null; }
  }
  let assignOpen = $state(false);
  let bulkBusy = $state(false);
  // The pressed control says what it is DOING, in words, on its own face —
  // the whole bar used to go half-opacity and nothing named the work. Opacity
  // is not a language (doctrine: disabled is not a dimmer switch). `bulkOn`
  // names WHICH control is working so the label lands on that button and no
  // other; `bulkVerb` is the word it wears while it does.
  let bulkOn = $state('');
  let bulkVerb = $state('');
  function toggleSel(id) {
    const s = new Set(selected);
    if (s.has(id)) s.delete(id); else s.add(id);
    selected = s;
  }
  function clearSel() { selected = new Set(); assignOpen = false; }
  // Both writers take `selectedLive` — the ticked rows THIS LANE IS SHOWING —
  // never the raw Set. See the note on selectedLive: a bulk write must not be
  // able to reach a row the operator cannot see.
  //
  // A BULK WRITE MUST BE REVERSIBLE. Assign/Confirm overwrite one field on up
  // to 120 rows in one shot and the previous value was never captured, so a
  // mis-tap on the wrong crew name was unrecoverable by hand. Snapshot the
  // field this write is about to clobber, per row, BEFORE the write — then the
  // Undo button hands those exact per-row values back through bulkPatchJobs
  // (the per-row twin of bulkUpdateJobs; same one write, same stamps).
  function snapshotOf(ids, field) {
    return ids.map(id => {
      const j = store.jobs.find(x => String(x.id) === String(id));
      return { id, fields: { [field]: j?.[field] ?? '' } };
    });
  }
  async function bulkAssign(cn) {
    if (bulkBusy) return;
    const ids = selectedLive;
    if (ids.length === 0) return;
    const prev = snapshotOf(ids, 'cleaner');
    bulkBusy = true; assignOpen = false;
    bulkOn = 'assign'; bulkVerb = cn ? 'Assigning…' : 'Unassigning…';
    try {
      const n = await bulkUpdateJobs(ids, { cleaner: cn });
      toast.undo(
        cn ? `Assigned ${cn} to ${n} job${n === 1 ? '' : 's'}` : `Unassigned ${n} job${n === 1 ? '' : 's'}`,
        () => bulkPatchJobs(prev),
        { undoVerb: 'put those jobs back' }
      );
      clearSel();
    } catch (e) { toast.error(actionFailed(cn ? `assign ${cn} to those jobs` : 'unassign those jobs', e)); }
    finally { bulkBusy = false; bulkOn = ''; bulkVerb = ''; }
  }
  async function bulkConfirm() {
    if (bulkBusy) return;
    const ids = selectedLive;
    if (ids.length === 0) return;
    const prev = snapshotOf(ids, 'status');
    bulkBusy = true;
    bulkOn = 'confirm'; bulkVerb = 'Confirming…';
    try {
      const n = await bulkUpdateJobs(ids, { status: 'confirmed' });
      toast.undo(
        `Confirmed ${n} job${n === 1 ? '' : 's'}`,
        () => bulkPatchJobs(prev),
        { undoVerb: 'put those jobs back' }
      );
      clearSel();
    } catch (e) { toast.error(actionFailed('confirm those jobs', e)); }
    finally { bulkBusy = false; bulkOn = ''; bulkVerb = ''; }
  }
  // Finish the selection UX: Esc closes the assign menu first, then clears the
  // whole selection; a click anywhere outside the assign group dismisses the
  // menu. Wired only while the BAR IS UP (`selectedLive`, not the raw Set) —
  // a global Escape handler that wipes a selection with nothing on screen to
  // show for it is a keystroke with an invisible consequence.
  $effect(() => {
    if (selectedLive.length === 0) return;
    function onKey(e) {
      if (e.key !== 'Escape') return;
      if (assignOpen) assignOpen = false;
      else clearSel();
    }
    function onClick(e) {
      if (assignOpen && !e.target.closest?.('.bb-assign')) assignOpen = false;
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onClick);
    };
  });

  // Enter/Space on a focused row opens its drill — the activation a real
  // <button> gave for free before the row had to become a role=button div.
  function rowKey(e, id) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    openJob(id);
  }

  // ─── Audit predicates ───
  // A job needs sales-channel review if there's a soldBy person but no
  // -online/-direct suffix to disambiguate the commission rate (30% vs 40%
  // for Ian). salesAttribution() returns null for ambiguous entries.
  //
  // A job needs cash-collector review if it was paid in cash but no
  // cashCollector was recorded. The legacy data accumulated 22 of these,
  // hiding ~$6.3k in cash from the netOwed math.
  function needsSalesChannel(j) {
    const raw = String(j?.soldBy || '').toLowerCase().trim();
    if (!raw) return false;
    // Only a salesperson named without a channel needs a pick; any other
    // name is whoever booked it in-house.
    if (!isSalesPerson(raw)) return false;
    // Has a person name but no valid `<person>-<channel>` form → needs picking.
    return salesAttribution(raw) === null;
  }
  function needsCashCollector(j) {
    if (!isJobDone(j)) return false;
    if (!isJobPaid(j)) return false;
    if (String(j?.payMethod || '').toLowerCase() !== 'cash') return false;
    return !String(j?.cashCollector || '').trim();
  }
  function needsReview(j) {
    return needsSalesChannel(j) || needsCashCollector(j);
  }

  // ─── Audit stats — Ian/Sam-only audit lane ───
  // Counts visible only to admin/sales (the Jobs page already gates writes
  // via canEdit in JobDrill; this just surfaces the lane).
  const audit = $derived.by(() => {
    const sales = visibleJobs.filter(needsSalesChannel);
    const cash  = visibleJobs.filter(needsCashCollector);
    const salesTotal = sales.reduce((s, j) => s + (Number(j.total) || 0), 0);
    const cashTotal  = cash.reduce((s, j) => s + (Number(j.total) || 0), 0);
    // Who collected the orphan cash? (which cleaner is on each job)
    const cashByCleaner = {};
    for (const j of cash) {
      const k = String(j.cleaner || '').trim() || '—';
      cashByCleaner[k] = (cashByCleaner[k] || 0) + (Number(j.total) || 0);
    }
    return {
      salesCount: sales.length,
      salesTotal,
      cashCount: cash.length,
      cashTotal,
      cashByCleaner,
      total: sales.length + cash.length
    };
  });

  // Bulk cash-collector backfill — proxies to the store's rescue helper.
  // Same one the Crew page calls; this just gives Ian/Sam a second entry
  // point from inside the Jobs lane where the work actually happens.
  let backfillBusy = $state(false);
  async function runCashBackfill() {
    if (backfillBusy) return;
    backfillBusy = true;
    try {
      const s = await backfillCashCollectors();
      if (s.jobsFixed === 0) {
        toast.info('No cash to backfill — every cash job already has a collector.');
      } else {
        const breakdown = Object.entries(s.byCleaner)
          .map(([who, amt]) => who + ' ' + money(amt))
          .join(' · ');
        toast.success(`Backfilled ${s.jobsFixed} cash jobs · ${money(s.totalCash)} total · ${breakdown}`);
      }
    } catch (e) {
      toast.error(actionFailed('backfill the cash collectors', e));
    } finally {
      backfillBusy = false;
    }
  }

  // O(1) client lookups — one Map per clients change instead of a per-row
  // (and per-keystroke) Array.find over the whole client list.
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  // ONE SEARCH LAW. Four hand-rolled `.includes()` tests used to live here, so
  // the same word reached a different set of jobs on this board than it did in
  // the command palette. searchRecords runs the real index (tiers, plural
  // fallback, typo rescue, month and amount words) over the WHOLE visible book
  // and hands back a membership set — the board keeps its own chronological
  // sort, because a dispatch list ranked by relevance is not a dispatch list.
  //
  // Keyed off `visibleJobs` (stable between store changes) rather than the
  // already-narrowed array, so the index is built once per data change and
  // reused for the whole typing burst instead of once per keystroke.
  const searchHits = $derived.by(() => {
    const term = q.trim();
    if (!term) return null;
    // The client book comes along: a job's searchable name and address are
    // the CUSTOMER's, and without it "abernathy" stops finding their job.
    return new Set(searchRecords('job', visibleJobs, term, { clients: store.clients }));
  });

  const filtered = $derived.by(() => {
    const term = q.trim().toLowerCase();
    let arr = visibleJobs;
    if (filter === 'upcoming') arr = arr.filter(j => (j.date || '') >= today && !isJobDone(j));
    if (filter === 'today')    arr = arr.filter(j => j.date === today);
    if (filter === 'inflight') arr = arr.filter(j => !!jobStage(j));
    if (filter === 'notdone')  arr = arr.filter(notMarkedDone);
    if (filter === 'done')     arr = arr.filter(isJobDone);
    if (filter === 'unpaid')   arr = arr.filter(j => isJobDone(j) && !isJobPaid(j));
    if (filter === 'orphans')  arr = arr.filter(j => !String(j.cleaner || '').trim());
    if (filter === 'review')   arr = arr.filter(needsReview);
    if (cleanerFilter !== 'all') {
      // Case-insensitive crew match so 'Duk' filter catches 'duk'/'DUK' too.
      const target = normCleaner(cleanerFilter);
      arr = arr.filter(j => normCleaner(j.cleaner) === target);
    }
    // phoneMatches stays as an OR: it is the app's one exact-digits law, and a
    // partial number typed with dashes must keep landing on the nose.
    if (term && searchHits) {
      arr = arr.filter(j => searchHits.has(j) || phoneMatches(clientById.get(j.clientId)?.phone, term));
    }
    arr = arr.slice().sort((a, b) => {
      // Upcoming/today/all: chronological asc; done: desc
      const dir = (filter === 'done') ? -1 : 1;
      const dateCmp = (a.date || '').localeCompare(b.date || '') * dir;
      if (dateCmp !== 0) return dateCmp;
      return (a.time || '').localeCompare(b.time || '') * dir;
    });
    return arr;
  });

  // THE CREW SEES THEIR PAY. Every dollar on this page was the job's price —
  // "$495 upcoming", "$90" on a row — while the job sheet, the calendar and
  // Home show a crew member their cut. Owners and office see prices.
  const amtOf = (j) => (canManage() ? (Number(j.total) || 0) : jobCut(j));
  const totalRevenue = $derived(filtered.reduce((s, j) => s + amtOf(j), 0));
  // The list renders at most 120 rows — slice once here, not per-row in the
  // template (the old inline slice allocated a fresh 120-element copy per row).
  const shown = $derived(filtered.slice(0, 120));

  // ═══ THE BULK BAR MUST DESCRIBE THE ROWS IT WILL ACTUALLY TOUCH ═══════════
  //
  // `selected` is a Set of job ids and NOTHING reconciled it against the lane.
  // Change the filter, the crew pill, or one character of the search box and
  // the rows leave the board — but the ids stayed in the Set, the floating bar
  // stayed on screen still claiming "5 selected", and
  // `bulkUpdateJobs([...selected], …)` would happily write `cleaner` or
  // `status: 'confirmed'` onto five jobs the operator could no longer see.
  //
  // The path is not exotic. Sam ticks four upcoming jobs, taps "Done" to check
  // whether one of them was already closed out, taps back, hits Confirm — and
  // "Confirm" meant whatever the Set still held, not what was on the board.
  //
  // THE OBVIOUS FIX IS THE WRONG ONE. Pruning the Set down to the lane on
  // every change makes the count honest, and quietly destroys work: "select a
  // few, search for one more, tick it too" is a real dispatch move, and under
  // pruning the first few silently vanish the moment the search box narrows
  // past them. That trades a write hazard for a data-loss annoyance.
  //
  // So the Set is left alone — it is the operator's INTENT, and intent
  // survives looking at something else — and the LANE is applied at the two
  // places it actually matters:
  //   · `selectedLive` is what the bar counts and what every bulk action
  //     writes, so an invisible row can never be touched;
  //   · when the two disagree the bar says so out loud ("2 hidden by this
  //     filter") instead of quietly under-reporting.
  // Clearing still clears everything, because "Clear" is unambiguous.
  const selectedLive = $derived.by(() => {
    if (selected.size === 0) return [];
    const out = [];
    for (const j of filtered) if (selected.has(j.id)) out.push(j.id);
    return out;
  });
  // How many ticked rows this lane is hiding. Drives the bar's honesty line.
  const selectedHidden = $derived(Math.max(0, selected.size - selectedLive.length));
  // Close the assign menu the moment the lane empties out from under it —
  // otherwise a menu hangs over a bar that is no longer there.
  $effect(() => { if (selectedLive.length === 0 && assignOpen) assignOpen = false; });

  // THE FLOATING-BAR CONTRACT. The bulk bar is a second thing pinned to the
  // bottom of the viewport, and the FAB disc sits exactly where it lands. One
  // class on <body> is how the app says "something already owns that corner",
  // so the disc can step aside for as long as the bar is up. The cleanup runs
  // on unmount too — leaving /jobs with rows ticked must not leave the class
  // behind on a page that has no bar.
  $effect(() => {
    document.body.classList.toggle('floating-bar', selectedLive.length > 0);
    return () => document.body.classList.remove('floating-bar');
  });

  // KPI rollups — one pass over visibleJobs computes every count/total the
  // header, the filter pills, and today's progress need (this used to be 7+
  // separate .filter() sweeps of the same array across three deriveds).
  const kpis = $derived.by(() => {
    let todays = 0, todaysTotal = 0, todaysDone = 0;
    let upcoming = 0, upcomingTotal = 0;
    let done = 0, doneTotal = 0;
    let unpaid = 0, unpaidTotal = 0;
    let orphans = 0, notDone = 0;
    let live = 0, stuck = 0, stuckTotal = 0;
    const crew = new Set();
    const outNow = new Set();
    for (const j of visibleJobs) {
      const total = amtOf(j);
      const jobDone = isJobDone(j);
      const stage = jobStage(j);
      if (j.date === today) {
        todays++; todaysTotal += total;
        if (jobDone) todaysDone++;
        if (j.cleaner) crew.add(j.cleaner);
      }
      if (stage) {
        if (j.date === today) { live++; if (j.cleaner) outNow.add(normCleaner(j.cleaner)); }
        // Started on a day that has passed and never closed out. See isStuck.
        else if ((j.date || '') < today) { stuck++; stuckTotal += total; }
      }
      if ((j.date || '') >= today && !jobDone) { upcoming++; upcomingTotal += total; }
      if (jobDone) {
        done++; doneTotal += total;
        if (!isJobPaid(j)) { unpaid++; unpaidTotal += total; }
      }
      if (!String(j.cleaner || '').trim()) orphans++;
      if (notMarkedDone(j)) notDone++;
    }
    return {
      todays, todaysTotal, todaysDone, crewToday: crew.size,
      upcoming, upcomingTotal,
      done, doneTotal,
      unpaid, unpaidTotal,
      orphans, notDone,
      live, outNow: outNow.size, stuck, stuckTotal
    };
  });

  // ─── Presentational-only derivations (no logic change) ───
  // Everything below shapes existing data into the trend chip and the labels
  // for the instrument-cluster header. None of it filters, sorts, or writes —
  // it only reads the same `visibleJobs` the KPIs already use.
  //
  // THE 14-DAY BOOKING TRACE USED TO LIVE HERE AND IT WAS DEAD. It built a
  // 14-bucket array out of a full sweep of `visibleJobs` to feed a sparkline
  // on the "Upcoming" tile — and that sparkline was deleted in the zero-charts
  // pass. Nothing has read `bookingTrace` since. It ran on every single store
  // change, allocating a Map and walking every job on the book, to produce a
  // value that was thrown away. (Verified before removal: `bookingTrace` had
  // exactly one occurrence in this file, its own declaration.)
  //
  // `doneTrace` below survives because `doneTrend` is real — it is the one
  // delta chip on this page, and it earns its keep on a same-shape week vs
  // week comparison.

  // 8-week trailing "done revenue" trace (oldest → newest). Buckets completed
  // jobs by ISO week-offset from today. Feeds the "Done" tile's week-over-week
  // trend chip (this week vs last week) and nothing else.
  const doneTrace = $derived.by(() => {
    const weeks = new Array(8).fill(0);
    const t0 = new Date(today + 'T12:00:00').getTime(); // loop-invariant
    for (const j of visibleJobs) {
      if (!isJobDone(j) || !j.date) continue;
      const tj = new Date(j.date + 'T12:00:00').getTime();
      if (!Number.isFinite(tj)) continue;
      const dayDiff = Math.floor((t0 - tj) / 86_400_000);
      const wIdx = 7 - Math.floor(dayDiff / 7);
      if (wIdx >= 0 && wIdx < 8) weeks[wIdx] += Number(j.total) || 0;
    }
    return weeks;
  });
  // % change this week vs last week of done revenue → trend chip on "Done".
  const doneTrend = $derived.by(() => {
    const w = doneTrace;
    const last = w[6] || 0;
    const curr = w[7] || 0;
    if (!last && !curr) return null;
    // No baseline, no comparison: "+100%" grown out of a zero week is not a trend.
    if (!last) return null;
    return ((curr - last) / last) * 100;
  });

  // Today's progress: how many of today's jobs are already done. Read by the
  // hero subtitle. (There is no percentage and no meter — see the header.)
  const todayProgress = $derived({
    total: kpis.todays,
    done: kpis.todaysDone
  });

  // One-line hero subtitle — live dispatch summary in the command header.
  const heroSub = $derived.by(() => {
    if (kpis.todays === 0) {
      return kpis.upcoming > 0
        ? `Nothing today · ${kpis.upcoming} upcoming ${canManage() ? 'worth' : '·'} ${money(kpis.upcomingTotal)}${canManage() ? '' : ' your pay'}`
        // Jobs that are all behind you are not "no jobs": the line sat over
        // a list of finished work saying the board had never been used.
        : visibleJobs.length > 0 ? 'Nothing today or coming up'
        : (canManage() ? 'No jobs on the board yet' : 'Nothing assigned to you yet');
    }
    // A crew member's line is their day, not the board's takings or how many
    // crew the owner assigned.
    if (!canManage()) {
      return `${kpis.todays} job${kpis.todays === 1 ? '' : 's'} today · ${todayProgress.done} done`;
    }
    const parts = [
      `${money(kpis.todaysTotal)} on today's board`,
      `${todayProgress.done}/${todayProgress.total} done`
    ];
    // "N crew out" used to mean "N crew ASSIGNED to a job today" — a different
    // claim entirely, and the wrong one to put in a dispatch summary at 7am.
    // Say the true thing, and only say "out" when a stamp backs it up.
    if (kpis.live > 0) {
      parts.push(`${kpis.live} in progress`);
      if (kpis.outNow > 0) parts.push(`${kpis.outNow} crew out`);
    } else if (hasCrew) {
      // A one-person business: the owner on their own jobs isn't "1 crew".
      parts.push(`${kpis.crewToday} crew assigned`);
    }
    return parts.join(' · ');
  });
  // Eyebrow — today's full date, sentence case (no shouty caps in chrome).
  const heroEyebrow = $derived(
    new Date(today + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' })
  );
  // Wrap hygiene (display only): heroSub's ·-separated units, so each atomic
  // phrase ("$1,390 on today's board", "2/3 done") renders in a nowrap span
  // and the line wraps BETWEEN units, never mid-phrase. Single-part lines
  // ("No jobs on the board yet") stay freely wrappable.
  const heroSubParts = $derived(heroSub.split(' · '));

  // Per-day rollup for the date-group headers — count, $ total, and how many
  // are already done that day (for the slim per-day progress rail). Keyed by
  // ISO date over the *currently filtered* list so it always matches what's
  // rendered. Pure read; the actual grouping in the template is unchanged.
  const dayRollup = $derived.by(() => {
    const map = new Map();
    for (const j of filtered) {
      if (!j.date) continue;
      // Label memoized per unique date here — not re-built per rendered row.
      if (!map.has(j.date)) map.set(j.date, { count: 0, total: 0, done: 0, live: 0, unconf: 0, label: dayLabelFor(j.date) });
      const r = map.get(j.date);
      r.count++;
      r.total += amtOf(j);
      if (isJobDone(j)) r.done++;
      else if (jobStage(j)) r.live++;
      // Readiness: booked but never confirmed, and nobody is en route — the
      // one per-day number that says whether tomorrow is actually locked in.
      else if (j.status !== 'confirmed') r.unconf++;
    }
    return map;
  });

  // ─── Atlas presentational shaping (no data math) ──────────────────────
  // The four command-header Metrics, mapped straight off `kpis`. Big calm
  // money + counts; ink-first values, tone as small dots only (chroma diet).
  // doneTrend is the only delta chip — earned by a real wk/wk
  // comparison. None of this changes how anything is computed or written.
  const headerMetrics = $derived([
    {
      key: 'today',
      label: 'Today',
      value: money(kpis.todaysTotal),
      sub: kpis.todays === 0
        ? 'nothing on the board'
        : `${kpis.todays} job${kpis.todays === 1 ? '' : 's'}${hasCrew ? ` · ${kpis.crewToday} crew` : ''} · ${todayProgress.done}/${todayProgress.total} done`,
      tone: 'neutral',
      delta: null
    },
    {
      key: 'upcoming',
      label: 'Upcoming',
      value: money(kpis.upcomingTotal),
      sub: `${kpis.upcoming} on the books`,
      tone: 'neutral',
      delta: null
    },
    {
      key: 'done',
      label: 'Done',
      value: money(kpis.doneTotal),
      sub: `${kpis.done} completed`,
      tone: 'positive',
      delta: doneTrend
    },
    {
      key: 'unpaid',
      label: 'Unpaid',
      value: money(kpis.unpaidTotal),
      sub: kpis.unpaid === 0 ? 'all caught up' : `${kpis.unpaid} awaiting payment`,
      tone: kpis.unpaid > 0 ? 'negative' : 'neutral',
      delta: null
    }
  ]);

  // Status filter options (with live counts) — derived so the markup stays
  // declarative. Mirrors the exact filter keys the `filtered` logic reads.
  const statusFilters = $derived([
    { k: 'upcoming', l: 'Upcoming', n: kpis.upcoming, warn: false },
    { k: 'today',    l: 'Today',    n: kpis.todays, warn: false },
    // Only earns a chip when something is actually in flight — a permanent
    // "In progress 0" is a filter that never does anything.
    ...((kpis.live + kpis.stuck) > 0
      ? [{ k: 'inflight', l: 'In progress', n: kpis.live + kpis.stuck, warn: kpis.stuck > 0 }]
      : []),
    // States its count like its neighbours — a bare "Done" between
    // "Today 2" and "Unpaid 2" was the one chip you had to tap to size.
    { k: 'done',     l: 'Done',     n: kpis.done, warn: false },
    { k: 'unpaid',   l: 'Unpaid',   n: kpis.unpaid, warn: true },
    ...(kpis.notDone > 0 ? [{ k: 'notdone', l: 'Not marked done', n: kpis.notDone, warn: true }] : []),
    // Only with a crew to assign: on a one-person business every job is the
    // owner's, and "Missing cleaner 1" was an alarm about nobody.
    ...(cleanerNames.length > 0 ? [{ k: 'orphans', l: 'Nobody assigned', n: kpis.orphans, warn: true }] : []),
    ...(canManage() && audit.total > 0 ? [{ k: 'review', l: 'Needs review', n: audit.total, warn: true }] : []),
    { k: 'all',      l: 'All', n: null, warn: false }
  ]);

  // Active-filter label for the list panel header (what the dispatch board is
  // currently showing). Pure display string off the existing `filter` state.
  const filterLabel = $derived(
    ({ upcoming: 'Upcoming', today: 'Today', inflight: 'In progress', notdone: 'Not marked done', done: 'Completed', unpaid: 'Unpaid', orphans: 'Nobody assigned', review: 'Needs review', all: 'All jobs' })[filter] || 'Jobs'
  );

  // Is the board narrowed by anything the user chose? Drives the split empty
  // state (true-empty vs filtered-empty) and the footer's "filtered:" prefix.
  // Pure read of existing state — no filter logic lives here.
  const isNarrowed = $derived(
    q.trim() !== '' || cleanerFilter !== 'all' || filter !== 'all'
  );
  // The footer's "Filtered ·" is for a view the owner chose — not the
  // Upcoming view the page opens on, and not All. See Invoices.
  const footerFiltered = $derived(
    q.trim() !== '' || cleanerFilter !== 'all' || (filter !== 'upcoming' && filter !== 'all')
  );
  // Workspace-wide emptiness, not list emptiness — a five-year-old book with a
  // quiet week is not a day-one workspace and must never be handed a tutorial.
  const dayOne = $derived(isDayOne(store));
  const crewHasJobs = $derived(canManage() || visibleJobs.length > 0);
  // Reset the pills to the widest view. Additive UI affordance for the
  // filtered-empty state; touches only the same three state vars the pills do.
  function clearFilters() {
    q = '';
    filter = 'all';
    cleanerFilter = 'all';
  }

  // Day-divider label for a given ISO date — Today / Tomorrow / weekday. Pulled
  // out of the template so the markup reads clean; identical logic to before.
  const tomorrow = $derived(isoOffsetDays(today, 1));
  function dayLabelFor(iso) {
    if (iso === today) return 'Today';
    if (iso === tomorrow) return 'Tomorrow';
    return new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  }
</script>

<div class="bento">

  <!-- ───────── COMMAND HEADER ─────────
       One hero band: the dispatch identity (eyebrow date + "Dispatch" + live
       summary), the four headline Metrics inline, then search + status +
       crew filters folded into the same surface. No separate StatStrip row,
       no standalone FilterBar — the header IS the cockpit. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="cmd-id">
        <span class="eyebrow">{heroEyebrow}</span>
        <h1 class="cmd-title">Jobs</h1>
        <p class="cmd-sub">{#each heroSubParts as part, pi}{#if pi > 0}{' · '}{/if}<span class:nw={heroSubParts.length > 1}>{part}</span>{/each}</p>
      </div>
      <!-- Right side of the identity row: the page's ONE primary action — the
           same slot Invoices, Quotes and Leads put New invoice / New quote /
           New lead in, so all four bands read eyebrow → title → sub → action.

           A progress meter used to sit here ("0% ▭▭▭ 0/3 done today"). It was
           deleted because it said nothing the line above doesn't: the subtitle
           already reads "$1,390 on today's board · 0/3 done", and the Today
           tile says it a third time. A bar is also exactly the meter the design
           law bans, and a big "0%" is a dispiriting hero to open at 7am on a
           day that has not started yet. -->
      <div class="cmd-head-right">
        <!-- Managers only: the `quickadd:job` listener lives in <QuickAdds />,
             which is mounted behind canManage(). For a crew member this was a
             button that did nothing at all. -->
        {#if canManage()}
          <div class="cmd-actions">
            <button class="new-btn" type="button" onclick={() => window.dispatchEvent(new CustomEvent('quickadd:job'))} title="Schedule a job">
              <Icon name="plus" size={15} />
              <span>New job</span>
            </button>
          </div>
        {/if}
      </div>
    </div>


    <!-- Four big calm headline numbers — the command quartet.
         WHICH ONE IS ON WAS A COLOUR-ONLY FACT. `class:active` is the entire
         selected state on this row and on both pill groups below — so the
         lane the board is filtered to was legible to a sighted user and
         invisible to everybody else: a screen reader read four identical
         "Filter to Done" buttons with nothing saying one of them was already
         doing it. `aria-pressed` is the app's own grammar for this (Clients'
         focus chips, Crew's period chips, Calendar's view switch all carry
         it); these three groups were the ones that never got it. -->
    <!-- A crew member with no jobs yet has nothing to count, search or
         filter: the tiles, the search box and four chips all sat above one
         sentence saying so. They arrive with the first job. -->
    {#if crewHasJobs}
    <div class="cmd-metrics">
      {#each headerMetrics as m (m.key)}
        <button
          class="cmd-metric"
          class:active={filter === m.key}
          type="button"
          onclick={() => filter = m.key}
          aria-pressed={filter === m.key}
          aria-label="Filter to {m.label}"
        >
          <Metric label={m.label} value={m.value} sub={m.sub} tone={m.tone} delta={m.delta} />
        </button>
      {/each}
    </div>

    <!-- Search + status + crew — one calm control bar inside the hero. -->
    <div class="cmd-controls">
      <label class="cmd-search">
        <Icon name="search" size={15} />
        <input
          type="search"
          bind:value={q}
          placeholder="Search jobs, clients, addresses…"
          aria-label="Search jobs"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="search"
        />
      </label>

      <div class="pills" role="group" aria-label="Status filter">
        {#each statusFilters as opt (opt.k)}
          {#if opt.n === null || opt.n > 0 || opt.k === 'upcoming' || opt.k === 'today'}
            <button class="pill" class:active={filter === opt.k} class:warn={opt.warn} aria-pressed={filter === opt.k} onclick={() => filter = opt.k} type="button">
              {opt.l}
              {#if opt.n !== null && opt.n > 0}<span class="pill-count">{opt.n}</span>{/if}
            </button>
          {/if}
        {/each}
      </div>
    </div>
    {/if}

    <!-- A crew member sees only their own route, so "Everyone | Duk" was a
         filter with one real choice. Managers with at least two crew get it. -->
    {#if canManage() && cleaners.length > 2}
      <div class="cmd-scope">
        <span class="cmd-scope-label">Crew</span>
        <div class="pills" role="group" aria-label="Crew filter">
          {#each cleaners as cn (cn)}
            <button class="pill pill-crew" class:active={cleanerFilter === cn} aria-pressed={cleanerFilter === cn} onclick={() => cleanerFilter = cn} type="button">
              {#if cn !== 'all'}<span class="crew-mono" style="background:{colorFor(cn)}" aria-hidden="true">{initials(cn)}</span>{/if}
              {cn === 'all' ? 'Everyone' : cn}
            </button>
          {/each}
        </div>
      </div>
    {/if}
    </section>

  <!-- ───────── AUDIT LANE ─────────
       Admin/sales-only money-on-the-table prompts, folded into Atlas insight
       panels (semantic tone, one clickable body each). Sales = channel
       ambiguity (negative: commission won't compute). Cash = orphan cash with
       a one-tap backfill. Each renders only when its signal exists. -->
  {#if canManage() && audit.salesCount > 0}
    <Panel span={6} tone="negative">
      {#snippet header()}
        <span class="eyebrow insight-eye-neg">Sales missing channel</span>
        <span class="insight-num neg">{money(audit.salesTotal)}</span>
      {/snippet}
      <button class="insight-btn" type="button" onclick={() => filter = 'review'}>
        <p class="insight-body">
          <strong>{audit.salesCount} sale{audit.salesCount === 1 ? '' : 's'}</strong> have a bare name —
          pick <em>online</em> (30%) or <em>direct</em> (40%) so commission computes.
        </p>
        <span class="insight-cta">Review jobs <Icon name="arrow-right" size={12} /></span>
      </button>
    </Panel>
  {/if}

  <!-- STUCK — the one way a job silently dies in the middle of the loop.
       Somebody arrived, or started, on a day that has already gone by, and
       "done" was never tapped. The work happened; nothing invoiced it, nobody
       got paid for it, and it shows on no counter in the app. Everyone sees
       this one, not just admin — the crew member who left it open is the
       person who can close it. -->
  {#if kpis.stuck > 0}
    <Panel span={6} tone="gold">
      {#snippet header()}
        <span class="eyebrow insight-eye-warn">Left open</span>
        <span class="insight-num">{money(kpis.stuckTotal)}</span>
      {/snippet}
      <button class="insight-btn" type="button" onclick={() => filter = 'inflight'}>
        <p class="insight-body">
          <strong>{kpis.stuck} job{kpis.stuck === 1 ? '' : 's'}</strong> from a day that has passed were
          started on site but never marked done — so nothing invoiced them and no one was paid for them.
        </p>
        <span class="insight-cta">Close them out <Icon name="arrow-right" size={12} /></span>
      </button>
    </Panel>
  {/if}

  {#if canManage() && audit.cashCount > 0}
    <Panel span={6} tone="negative">
      {#snippet header()}
        <span class="eyebrow insight-eye-neg">Cash missing collector</span>
        <span class="insight-num neg">{money(audit.cashTotal)}</span>
      {/snippet}
      <div class="insight-stack">
        <p class="insight-body">
          <strong>{audit.cashCount} cash payment{audit.cashCount === 1 ? '' : 's'}</strong>
          with no collector — won't reduce what's owed back.
          <span class="dim">{#each Object.entries(audit.cashByCleaner) as [who, amt], bi}{#if bi > 0}{' · '}{/if}<span class="nw">{who} {money(amt)}</span>{/each}</span>
        </p>
        <div class="insight-actions">
          <button class="btn-ghost" type="button" onclick={() => filter = 'review'}>Review</button>
          <button class="btn-fix" type="button" onclick={runCashBackfill} disabled={backfillBusy}>
            {backfillBusy ? 'Working…' : 'Auto-fix all'}<Icon name="arrow-right" size={12} />
          </button>
        </div>
      </div>
    </Panel>
  {/if}

  <!-- ───────── DISPATCH LIST ─────────
       The date-grouped board inside one Panel. Day-group headers carry count,
       per-day progress + total; each row keeps the cleaner monogram, sales
       chip, status pill, cash badge, and amount. Filtering / sorting / grouping
       logic is unchanged — only the surface is recomposed in Atlas. -->
  <Panel span={12}>
    {#snippet header()}
      <!-- Eyebrow (which view) → title (the honest count) → meta (the money):
           the same three parts every list panel in the cockpit carries. -->
      <div class="phead">
        <span class="eyebrow">{filterLabel}</span>
        <h2 class="phead-title">{filtered.length} job{filtered.length === 1 ? '' : 's'}</h2>
      </div>
      {#if filtered.length > 0}
        <span class="phead-end">
        <span class="phead-meta">{money(totalRevenue) + (canManage() ? '' : ' your pay')}</span>
        {#if canManage()}
        <button class="sel-toggle" type="button" onclick={() => { if (selecting) { selecting = false; clearSel(); } else { selecting = true; } }} aria-pressed={selecting}>
          {selecting ? 'Done' : 'Select'}
        </button>
        {/if}
        </span>
      {/if}
    {/snippet}

    {#if store.loadState === 'loading' && filtered.length === 0}
      <!-- LOADING, not empty. Until the store says 'ready' an empty board is
           UNKNOWN — and "no jobs on the board" over a day that simply hasn't
           arrived is the one lie a dispatch surface can't afford. -->
      <ListSkeleton rows={4} cols={['48px', '38px', '1fr', '84px']} note="Loading the board" />
    {:else if filtered.length === 0}
      <!-- Split empty voices: nothing booked at all vs. the filters hid it.
           Never let Sam think jobs vanished — the reset is a real action.
           THREE voices now, not two: a brand-new workspace is a different
           event from "your first job is still ahead of you", and on day one
           the honest primary is NOT this page's own verb. There are no
           clients to book yet, so "Open the calendar" would be a button that
           opens a form the operator cannot complete. -->
      {#if !canManage() && visibleJobs.length === 0}
        <!-- A crew member nobody has put on a job yet. The branches below
             test the WHOLE book (store.jobs), which is the owner's — so the
             new hire was told "Everything on the books is done. Book the next
             one" and handed a New job button that cannot work on their
             device. Same waiting voice as their home screen. -->
        <EmptyState
          kind="waiting"
          icon="jobs"
          title="No jobs assigned to you yet"
          hint="When the office books a job with your name on it, it shows up here with the address and any notes for the stop."
        />
      {:else if !canManage() && filter === 'upcoming' && !q.trim()}
        <!-- Their route is clear ahead; booking is not their verb. -->
        <EmptyState
          kind="waiting"
          icon="jobs"
          title="Nothing coming up"
          hint="Nothing ahead on your route. New jobs booked for you show up here."
          actionLabel="Show done jobs"
          onaction={() => { filter = 'done'; }}
        />
      {:else if filter === 'upcoming' && !q.trim() && cleanerFilter === 'all' && store.jobs.length > 0}
        <!-- The page's own default view, with nothing ahead. That is not a
             filter hiding anything — it is an empty week, and the next move
             is booking, not clearing. -->
        <EmptyState
          kind="waiting"
          icon="jobs"
          title="Nothing coming up"
          hint={kpis.notDone > 0
            ? `Nothing booked ahead — but ${kpis.notDone === 1 ? 'an earlier job isn’t' : kpis.notDone + ' earlier jobs aren’t'} marked done yet.`
            : "Everything on the books is done. Book the next one, or look back at what's finished."}
          actionLabel="New job"
          onaction={() => window.dispatchEvent(new CustomEvent('quickadd:job', { detail: {} }))}
          secondaryLabel={kpis.notDone > 0 ? (kpis.notDone === 1 ? 'Show it' : 'Show them') : 'Show done jobs'}
          onsecondary={() => { filter = kpis.notDone > 0 ? 'notdone' : 'done'; }}
        />
      {:else if isNarrowed && store.jobs.length > 0}
        <!-- A filter can only hide jobs that exist. -->
        <EmptyState
          kind="filtered"
          icon="jobs"
          title="Nothing matches this view"
          hint={q ? 'No job matches “' + q + '”.' : 'The status or crew filter is hiding every job.'}
          actionLabel="Clear filters"
          onaction={clearFilters}
        />
      {:else if dayOne && canManage()}
        <EmptyState
          kind="day-one"
          icon="jobs"
          title="No jobs on the board yet"
          hint="This is the list your crew works from — it fills up the moment you book someone in."
          steps={['Add a client.', 'Book them on the calendar.', 'The job shows up here for the crew.']}
          actionLabel="Add your first client"
          onaction={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}
          secondaryLabel="Open the calendar"
          secondaryHref="#/calendar"
          footnote="Booking a job does not message anybody — confirmations are yours to send."
        />
      {:else}
        <EmptyState
          kind="first-run"
          icon="jobs"
          title="No jobs on the board yet"
          hint="Schedule the first one from the calendar."
          actionLabel="Open calendar"
          actionHref="#/calendar"
        />
      {/if}
    {:else}
      <ol class="dispatch">
        {#each shown as j, i (j.id ?? `${j.date}-${j.clientId}-${j.time}`)}
          {@const c = clientById.get(j.clientId)}
          {@const isDone = isJobDone(j)}
          {@const isConf = j.status === 'confirmed'}
          {@const isPaid = isJobPaid(j)}
          {@const stage = jobStage(j)}
          {@const stuck = isStuck(j)}
          {@const prev = i > 0 ? shown[i - 1] : null}
          {@const isNewDate = !prev || prev.date !== j.date}

          {#if isNewDate && j.date}
            {@const roll = dayRollup.get(j.date) || { count: 0, total: 0, done: 0, live: 0, unconf: 0, label: dayLabelFor(j.date) }}
            {@const isPast = j.date < today}
            {@const dayClosed = roll.count > 0 && roll.done === roll.count}
            <!-- A 56px green fill-bar used to sit beside the date showing the
                 day's done fraction. It drew "2/3 done" — already printed with
                 its own tone dot in the meta on the right — a second time as a
                 bar, and it was hidden on phones anyway. Removed: a progress
                 rail is what the design grammar bans, and the words say it. -->
            <li class="day-group" class:is-today={j.date === today}>
              <span class="dg-left">
                {#if j.date === today}<span class="dg-today-dot" aria-hidden="true"></span>{/if}
                <span class="dg-label">{roll.label}</span>
              </span>
              <span class="dg-meta">
                <!-- A finished day is put to bed: quiet cobalt check, and the
                     total settles from ink to dim (see .dg-total transition). -->
                {#if roll.live > 0}<span class="dg-live"><span class="dg-live-dot" aria-hidden="true"></span>{roll.live} in progress</span>{/if}
                <!-- Readiness, per group: how much of this day is still soft.
                     Today/future only — a past day's confirmation state is
                     dead information. (The one-line constraint that used to be
                     the second half of this reason is gone: on a phone the
                     meta takes its own row so the date stops being starved.) -->
                {#if !isPast && roll.unconf > 0}<span class="dg-unconf"><span class="dg-dot" data-tone="amber" aria-hidden="true"></span>{roll.unconf} to confirm</span>{/if}
                {#if dayClosed}<span class="dg-closed"><span class="dg-dot" data-tone="cobalt" aria-hidden="true"></span>Day closed</span>{:else if roll.done > 0}<span class="dg-done"><span class="dg-dot" data-tone="green" aria-hidden="true"></span>{roll.done}/{roll.count} done</span>{/if}
                <span class="dg-count">{roll.count} job{roll.count === 1 ? '' : 's'}</span>
                <!-- A one-job day: the row under this header carries the same
                     figure, so the header doesn't say it a second time. -->
                {#if roll.count > 1}<span class="dg-total" class:dim={isPast || dayClosed}>{money(roll.total)}</span>{/if}
              </span>
            </li>
          {/if}

          {@const canConfirm = canManage() && !isDone && !isConf}
          {@const e164 = normalizePhone(c?.phone || '')}
          {@const addr = c?.address || ''}
          <li
            class="job-li"
            class:is-sel={selected.has(j.id)}
            class:selecting={selecting || selected.size > 0}
            class:swipe-on={swipeReady}
            use:rowSwipe={{
              enabled: swipeReady,
              leadSelector: canConfirm ? '.jz.lead' : null,
              trailSelector: (e164 || addr) ? '.jz.trail' : null,
              threshold: 0.5,
              flick: 0.4,
              onCommit: (side) => { if (side === 'lead') swipeConfirm(j); }
            }}
            use:longPress={{ enabled: swipeReady, onHold: () => holdRow(j) }}
          >
            {#if swipeReady}
              <!-- Behind the row, revealed by it moving. Real buttons (the tray
                   rests open on a short drag), out of the tab order. -->
              <div class="jz-zones" aria-hidden="true">
                <span class="jz lead">
                  {#if canConfirm}
                    <button class="jz-btn confirm" type="button" tabindex="-1"
                      aria-label="Confirm the job for {c?.name || j.clientName || 'this client'}"
                      onclick={(e) => { e.stopPropagation(); swipeConfirm(j); }}>
                      <Icon name="check" size={15} /><span class="jz-l">Confirm</span>
                    </button>
                  {/if}
                </span>
                <span class="jz trail">
                  {#if e164}
                    <a class="jz-btn" href={'tel:' + e164} tabindex="-1" aria-label="Call {c?.name || 'the client'}"
                      onclick={(e) => e.stopPropagation()}>
                      <Icon name="phone" size={15} /><span class="jz-l">Call</span>
                    </a>
                    <!-- Text sits between Call and Map, as it does on the Clients
                         and Quotes rows: "running ten minutes behind" is the
                         driveway message, and it was two screens away here. -->
                    <a class="jz-btn" href={'sms:' + e164} tabindex="-1" aria-label="Text {c?.name || 'the client'}"
                      onclick={(e) => e.stopPropagation()}>
                      <Icon name="messages" size={15} /><span class="jz-l">Text</span>
                    </a>
                  {/if}
                  {#if addr}
                    <a class="jz-btn" href={mapsHref(addr)} target="_blank" rel="noopener noreferrer" tabindex="-1"
                      aria-label="Directions to {addr}" onclick={(e) => e.stopPropagation()}>
                      <Icon name="map-pin" size={15} /><span class="jz-l">Map</span>
                    </a>
                  {/if}
                </span>
              </div>
            {/if}
            <!-- Bulk assign and confirm are a manager's tools; a crew member's
                 list has nothing to select for. -->
            {#if canManage()}
            <button
              class="jsel"
              type="button"
              onclick={() => toggleSel(j.id)}
              aria-pressed={selected.has(j.id)}
              aria-label="Select this job for a bulk action"
            >{#if selected.has(j.id)}<Icon name="check" size={12} />{/if}</button>
            {/if}
            <!-- role=button, not <button>: the row now contains its own
                 control (CrewKnows' tappable '+N more'), and a <button> may
                 not contain interactive content — the same reason ThreadList's
                 .thread and JobRow's .row are role=button divs. Keyboard
                 activation is restored by hand below; .job already carried the
                 full button reset, so nothing about the paint changes. -->
            <div
              class="job"
              role="button"
              tabindex="0"
              class:is-open={drills.jobId === j.id}
              class:is-seen={drills.jobId === null && lastOpened.jobId === j.id}
              aria-current={drills.jobId === j.id ? 'true' : undefined}
              data-status={isDone ? 'done' : isConf ? 'conf' : 'sched'}
              data-job-id={j.id}
              onclick={() => openJob(j.id)}
              onkeydown={(e) => rowKey(e, j.id)}
            >
              <span class="job-date">
                <span class="jd-day">{j.date?.slice(8, 10) || '—'}</span>
                <span class="jd-mon">{j.date ? new Date(j.date + 'T12:00:00').toLocaleDateString('en-CA', { month: 'short' }) : ''}</span>
              </span>
              <!-- The customer, like every other list's avatar. It was the
                   crew member's initial ("J") beside the customer's name —
                   read by anyone as the customer's. -->
              <span class="job-mono" style="background:{(c?.name || j.clientName) ? colorFor(c?.name || j.clientName) : 'rgba(255,255,255,0.05)'}" aria-hidden="true">
                {#if c?.name || j.clientName}{initials(c?.name || j.clientName)}{:else}<Icon name="client" size={14} />{/if}
              </span>
              <span class="r-main">
                <span class="r-line">
                  <span class="r-name">{c?.name || j.clientName || 'Unknown'}</span>
                  {#if fmtTime(j.time)}<span class="job-time"><Icon name="clock" size={10} />{fmtTime(j.time)}</span>{/if}
                </span>
                <span class="r-meta">
                  {#if j.service || c?.service}<span>{j.service || c?.service}</span>{/if}
                  <!-- A one-person business has nobody else to put on it: the job
                       sheet says "Just you", so the row says nothing. -->
                  {#if canManage() && hasCrew}<span class="job-crew">{j.cleaner ? displayCleaner(j.cleaner) : 'nobody on it'}</span>{/if}
                  {#if c?.address}<span class="job-addr">{c.address}</span>{/if}
                </span>
                {#if c?.access?.length || c?.pets?.length}
                  <!-- Same cap as JobRow's list mount: one fact on the row,
                       the rest behind a tappable '+N more'. The two crew
                       surfaces must agree about what a job row shows. -->
                  <span class="job-knows"><CrewKnows client={c} max={1} /></span>
                {/if}
              </span>
              <span class="job-side r-trail">
                <!-- Lean right cluster: only WARN-tone signals earn row space
                     (ok-tone sold/cash detail lives in JobDrill), and they read
                     as a tone dot + short text — never another filled capsule
                     stacked beside the status pill. -->
                {#if canManage() && needsSalesChannel(j)}
                  <span class="flag neg" title="Pick a channel — bare name doesn't pay commission"><span class="flag-dot" aria-hidden="true"></span>pick channel</span>
                {/if}
                <!-- Same predicate as the review lane, so the row flag and the
                     "Needs review" count can never disagree about a job. Red,
                     like its audit panel and CashBadge's orphan state — this is
                     uncredited money, not a nudge. -->
                {#if needsCashCollector(j)}
                  <span class="flag neg" title="Cash paid but no collector recorded"><span class="flag-dot" aria-hidden="true"></span>no collector</span>
                {/if}
                {#if isDone && !isPaid}<span class="flag" title="Done but payment not recorded"><span class="flag-dot" aria-hidden="true"></span>unpaid</span>{/if}
                {#if stuck}
                  <span class="flag" title="Started on site but never marked done"><span class="flag-dot" aria-hidden="true"></span>left open</span>
                {/if}
                {#if stage}
                  <!-- In flight: the stage REPLACES the status pill. Stacking
                       both is two chips saying one thing, and the booked-status
                       half stopped being true when the crew left the shop. -->
                  <span class="stage" class:is-stuck={stuck} title="{stage.label} since {stampOf(stage.at)}{stage.eta ? ' · ETA ' + stage.eta : ''}">
                    <span class="stage-dot" aria-hidden="true"></span>{stage.label}
                    <span class="stage-at">{stampOf(stage.at)}</span>
                  </span>
                {:else}
                  <StatusPill label={isDone ? 'Done' : isConf ? 'Confirmed' : 'Scheduled'} tone={isDone ? 'green' : isConf ? 'cobalt' : 'neutral'} />
                {/if}
                <span class="r-amt">{money(amtOf(j))}</span>
                <span class="r-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
              </span>
            </div>
          </li>
        {/each}
      </ol>

      <!-- The board proves its own total: the sum sits under the amount
           column, and says so out loud when the filters have narrowed it.
           Long lists only: the panel header states the same count and total. -->
      {#if filtered.length > 5}
      <div class="list-foot">
        <span class="foot-label">
          {footerFiltered ? 'Filtered · ' : ''}{filtered.length} job{filtered.length === 1 ? '' : 's'}{filtered.length > 120 ? ' · showing first 120' : ''}
        </span>
        <span class="foot-sum">{money(totalRevenue)}</span>
      </div>
      {/if}
    {/if}
  </Panel>

</div>

<!-- ───────── Bulk action bar — floats over the viewport. Lives OUTSIDE the
     .bento, yet still inside the component so Svelte's delegated click
     handlers fire (a body-portal would break them). The mount animation the
     bento used to carry is gone (data-anim), and with it the retained
     transform that would have trapped this position:fixed bar to the page
     instead of the viewport — but outside is still where it belongs. -->
{#if selectedLive.length > 0 && canManage()}
  <div class="bulkbar" role="region" aria-label="Bulk actions">
    <!-- The count is what the ACTIONS will touch, and when the lane is hiding
         other ticked rows the bar says so rather than quietly under-reporting
         a number the operator can check against the checkboxes on screen. -->
    <span class="bb-count">
      {selectedLive.length} selected
      {#if selectedHidden > 0}<span class="bb-hidden">· {selectedHidden} hidden by this filter</span>{/if}
    </span>
    <div class="bb-actions">
      <div class="bb-assign">
        <button class="bb-btn" type="button" onclick={() => assignOpen = !assignOpen} disabled={bulkBusy} aria-expanded={assignOpen}>
          <Icon name="crew" size={13} />
          {bulkOn === 'assign' ? bulkVerb : 'Assign crew'}
          <Icon name="chevron-down" size={12} />
        </button>
        {#if assignOpen}
          <div class="bb-menu" role="menu">
            {#each cleanerNames as cn (cn)}
              <button class="bb-menu-item" type="button" role="menuitem" onclick={() => bulkAssign(cn)}>{cn}</button>
            {/each}
            {#if cleanerNames.length === 0}<span class="bb-menu-empty">No crew yet</span>{/if}
            <button class="bb-menu-item bb-menu-clear" type="button" role="menuitem" onclick={() => bulkAssign('')}>— Unassign</button>
          </div>
        {/if}
      </div>
      <button class="bb-btn" type="button" onclick={bulkConfirm} disabled={bulkBusy}>
        <Icon name="check-circle" size={13} />
        {bulkOn === 'confirm' ? bulkVerb : 'Confirm'}
      </button>
      <button class="bb-btn bb-ghost" type="button" onclick={clearSel} disabled={bulkBusy}>Clear</button>
    </div>
  </div>
{/if}

<!-- The held row's menu — one for the list, filled by whichever row was
     held. Touch only: on a desk a row has a pointer and a drill. -->
{#if swipeReady}
  <ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Job actions" />
{/if}

<style>
  /* ═══════════ COMMAND HEADER ═══════════
     The hero band. Same identity rhythm as Invoices / Quotes / Leads:
     eyebrow, title, one-line live summary, then the metric quartet, then the
     control bar. Wrap hygiene — atomic units never break mid-phrase; the
     container wraps between them. Every .nw span fits a 375px column. */
  .nw { white-space: nowrap; }
  .cmd-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  /* "Wednesday, September 30" must never split mid-date (~150px, safe). */
  .cmd-id .eyebrow { white-space: nowrap; }
  .cmd-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
  }
  .cmd-sub {
    font-size: var(--t-sm);
    color: var(--ink-2);
    font-weight: 500;
    max-width: 56ch;
    font-variant-numeric: tabular-nums;
  }
  .cmd-actions { display: flex; align-items: center; gap: var(--s-3); flex-shrink: 0; flex-wrap: wrap; }
  /* The identity row's right half: progress readout above, primary action
     below, so the action lands on the same right edge as every other page. */
  .cmd-head-right {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--s-3);
    flex-shrink: 0;
    min-width: 0;
  }

  /* Primary action — flat cobalt, identical to the Invoices / Quotes / Leads
     New-X button. One shape for "make a new thing" across the cockpit. */
  .new-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: #fff;
    /* --accent-solid, not --cwc-cobalt: this fill carries a white label and
       only the solid rung clears AA. Hover/press are their own solid rungs,
       guarded behind (hover: hover) — filter:brightness on a fill that is
       already at the contrast floor pushes it under. */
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
  .new-btn:disabled { opacity: 0.6; cursor: default; box-shadow: none; }

  /* ═══════════ COCKPIT VOCABULARY LIVES IN app.css ═══════════
     `.cmd-metrics/.cmd-metric`, `.cmd-controls/.cmd-search`,
     `.pills/.pill/.pill-count` and `.list-foot/.foot-label/.foot-sum` used to
     be copied byte for byte into four routes, with a comment in each saying
     "change it in one file, change it in all four". They are one global block
     now, keyed to `.cmd-controls`/`.cmd-scope` so the dozen unrelated `.pill`
     spans in the drills keep their own size. `.cmd-scope` and the crew chip
     below are still this page's own. */

  /* Labelled secondary chip row — a modifier on the control bar, not a new
     control family. Same shape and class name on Leads (Source / Stage). */
  .cmd-scope {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    min-width: 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--panel-line);
  }
  .cmd-scope-label {
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    flex-shrink: 0;
  }
  .pill-crew { padding-left: 5px; gap: 8px; }
  .pill-crew:not(:has(.crew-mono)) { padding-left: var(--s-3); }
  .crew-mono {
    width: 24px; height: 24px;
    flex-shrink: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--t-xs);
    font-weight: 600;
    color: #fff;
    box-shadow: 0 0 0 1px rgba(255,255,255,0.08) inset;
  }

  /* ═══════════ INSIGHT PANELS (audit lane) ═══════════ */
  /* The eyebrow is ink; its 6px dot carries the tone (the app-wide eyebrow
     tick these used to recolour is gone). Left-open is a WARN, not a loss —
     the money isn't gone, it's un-closed. */
  .insight-eye-neg, .insight-eye-warn { color: var(--ink-2); }
  .insight-eye-neg::before, .insight-eye-warn::before {
    content: '';
    width: 6px; height: 6px; border-radius: 50%;
    display: inline-block;
    flex: none;
  }
  .insight-eye-neg::before  { background: var(--negative); }
  .insight-eye-warn::before { background: var(--amber); }
  .insight-num {
    color: var(--ink-0);
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  /* Chroma diet: ink number — the red eyebrow above it carries the alarm. */
  .insight-num.neg { color: var(--ink-0); }
  .insight-btn {
    appearance: none;
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    font: inherit;
    color: inherit;
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
  }
  .insight-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: var(--r-sm); }
  .insight-stack { display: flex; flex-direction: column; gap: var(--s-3); }
  .insight-body {
    font-size: var(--t-sm);
    color: var(--ink-1);
    line-height: 1.5;
  }
  .insight-body strong { color: var(--ink-0); }
  .insight-body em { font-style: normal; font-weight: 600; color: var(--ink-1); }
  .insight-body .dim { color: var(--ink-3); display: block; margin-top: 4px; }
  .insight-cta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--ink-2);
    /* Colour only. The gap used to grow on hover, which walks the arrow
       sideways under the cursor — a hover transform by another name. */
    transition: color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .insight-btn:hover .insight-cta { color: var(--ink-0); }
  }
  .insight-actions { display: inline-flex; gap: var(--s-2); align-items: center; flex-wrap: wrap; }
  .btn-ghost {
    appearance: none;
    background: transparent;
    border: 1px solid var(--panel-line);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    min-height: 44px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .btn-ghost:hover { color: var(--ink-0); background: var(--fill-hover); border-color: var(--line-2); }
  }
  /* The one loud button on the page — and it's still only a tinted hairline
     in the muted CARBON red, never a filled alarm. */
  .btn-fix {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: color-mix(in srgb, var(--red) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--red) 30%, transparent);
    color: var(--negative);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    min-height: 44px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .btn-fix:hover:not(:disabled) { background: color-mix(in srgb, var(--red) 18%, transparent); border-color: color-mix(in srgb, var(--red) 50%, transparent); }
  }
  .btn-fix:disabled { opacity: 0.6; cursor: wait; }

  /* ═══════════ DISPATCH LIST ═══════════ */
  .dispatch {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }

  /* ─── Day-group header — dispatch divider. Today gets a cobalt live dot +
     accent label; past/closed days settle their total to dim ink. Per-day
     progress rail fills in as jobs complete (static width, no looping motion). */
  .day-group {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4) 8px;
    /* Groups read as paragraphs — generous air above each new day. */
    margin-top: var(--s-5);
    border-bottom: 1px solid var(--panel-line);
    /* Rows slide UNDER the day label so the week rhythm survives a long
       scroll. The canvas is opaque, so the two backdrop-filter blur lines
       that used to sit here blurred nothing and cost a compositor layer on
       every one of these headers. Hairline below only. */
    position: sticky;
    /* Pinned to the SCROLLPORT edge, not the content edge: .main is padded,
       and top:0 left a strip of the rows scrolling past above the pinned
       label. The offset is .main's own top padding at each breakpoint. */
    top: calc(-1 * var(--s-5));
    z-index: 2;
    background: var(--bg-0);
  }
  @media (max-width: 960px) { .day-group { top: calc(-1 * var(--s-4)); } }
  .day-group:first-child { margin-top: 0; }
  .dg-left { display: inline-flex; align-items: center; gap: var(--s-2); min-width: 0; }
  .dg-today-dot {
    width: 7px; height: 7px;
    border-radius: 50%;
    background: var(--accent);
    flex-shrink: 0;
  }
  .dg-label {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: none;
    letter-spacing: 0.01em;
  }
  /* Today is named by its dot; the word is ink like every other day's. */
  .day-group.is-today .dg-label { color: var(--ink-0); }
  .dg-meta { display: inline-flex; align-items: baseline; gap: var(--s-2); white-space: nowrap; }
  /* CHROMA DIET. These three used to be coloured numbers — a green count, an
     amber count, a cobalt word — three hues competing in one 11px line. The
     number goes back to ink and the tone moves onto a 6px dot, the same
     vocabulary the dashboard's rail uses. Tone is a dot, never a figure. */
  .dg-done,
  .dg-unconf,
  .dg-closed {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
  }
  .dg-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4);
    flex: none;
  }
  .dg-dot[data-tone="green"]  { background: var(--green); }
  .dg-dot[data-tone="amber"]  { background: var(--amber); }
  .dg-dot[data-tone="cobalt"] { background: var(--cwc-cobalt-2); }
  /* Somebody is out there right now. Static ring, no loop — a day header that
     throbs for six hours is a distraction, and the row below carries the
     since-stamp anyway. */
  .dg-live {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.01em;
    color: var(--ink-1);
    white-space: nowrap;
  }
  .dg-live-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--cwc-cobalt-2);
    flex-shrink: 0;
  }
  .dg-count { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  /* Ink-first money; settles to dim ink when the day is past or closed. */
  .dg-total { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); letter-spacing: -0.01em; font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; transition: color 300ms var(--ease-out); }
  .dg-total.dim { color: var(--ink-3); }

  /* ─── Job row — flat editorial list row. Big date stamp, cleaner monogram,
     scannable client/service, right-side warn chips + amount. Rows divide
     with hairlines (no card chrome); hover is a flat brighten — cheap paint,
     no per-row gradients/shadows/transforms across a 120-row list. Status is
     encoded once, by the StatusPill. */
  .job {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: 48px 38px 1fr auto;
    gap: var(--s-3);
    align-items: center;
    padding: var(--s-3) var(--s-4);
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    /* One flat 0.04 step — the same row-hover value every list in the cockpit
       uses, including JobRow and the dashboard's ledger rows. */
    .job:hover { background: var(--fill-hover); }
    /* Un-dimming a finished row is a hover answer, so it belongs inside the
       hover guard with the rest — on touch the row simply reads at 0.86. */
    .job[data-status="done"]:hover { opacity: 1; }
  }
  .job[data-status="done"] { opacity: 0.86; }

  /* ─── HELD — the row whose drill is open ──────────────────────────────
     Selection is a PLACE, not an event. The desktop drill is a drawer that
     slides over a list which stays fully visible, so the row you opened
     stays marked while the sheet is up AND after it closes — you come back
     to where you were instead of re-finding it 60 rows down.

     No new vocabulary: this is the hover signature HELD rather than
     transient — the accent fill plus a cobalt edge. On a flat borderless
     row like this one the edge is a 2px inset rail (nothing is laid out or
     moved to make room for it).

     COMPOSITION WITH HOVER: the two must not fight. Hover on a held row
     deepens the fill one step and leaves the rail alone, so the cursor is
     still answered and the mark is still the mark. 18% is the
     `--accent-wash-hi` rung the doctrine adds; it is written as the
     color-mix it will become so the migration is a find-and-replace.
     Bulk-select (`.job-li.is-sel .job`, 0,3,0) still outranks the fill —
     a row that is both selected and open keeps the selected fill and gains
     the rail, which is the honest reading of both facts. */
  .job.is-open {
    background: var(--accent-fill);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  @media (hover: hover) {
    .job.is-open:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  }
  /* Seen — the job whose sheet you just closed. A 2px cobalt rail on the
     leading edge, nothing else: a landmark, not a state. Never paints at the
     same time as .is-open (the class only applies with no drill up), and
     inset so the row cannot shift a pixel when it lights. */
  .job.is-seen { box-shadow: inset 2px 0 0 var(--accent-edge); }

  /* ─── Bulk select ─── selection gutter + selected row state + floating bar */
  .job-li { display: flex; align-items: stretch; gap: 8px; border-bottom: 1px solid var(--panel-line); }
  /* ─── Row swipe shell (touch) ───
     The li clips the zones and hands X to the gesture; the row itself is the
     sliding surface, opaque so the zones stay hidden until it moves. No
     fallback inside translateX(): with --row-x unset the declaration is
     invalid and resolves to none, so a resting row carries no transform. */
  .job-li.swipe-on { position: relative; overflow: hidden; touch-action: pan-y; }
  .job-li.swipe-on .job {
    position: relative;
    z-index: 1;
    background-color: var(--bg-0);
    border-radius: 0;
    transform: translateX(var(--row-x));
    transition: background var(--d-fast) var(--ease-out), transform var(--row-t, var(--d-norm)) var(--ease-out);
    touch-action: pan-y;
  }
  /* A finished row dims its content, not its surface — a translucent row
     would show the tray through it. */
  .job-li.swipe-on .job[data-status="done"] { opacity: 1; }
  .job-li.swipe-on .job[data-status="done"] > * { opacity: 0.86; }
  .jz-zones { position: absolute; inset: 0; display: flex; justify-content: space-between; align-items: stretch; }
  .jz { display: flex; align-items: stretch; }
  /* Never as wide as the commit line, so a short drag has a resting place
     short of "do it". */
  .jz.lead { width: min(92px, calc(40% - 12px)); }
  .jz.lead:empty, .jz.trail:empty { width: 0; }
  /* Three buttons now (Call · Text · Map): half the row, under the 0.5 commit
     line so a short drag still has a resting place short of "do it". */
  .jz.trail { width: min(180px, calc(50% - 12px)); }
  .jz-btn {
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
  .jz-btn + .jz-btn { border-left: 1px solid var(--line); }
  .jz-btn:active { background: var(--bg-2); }
  .jz-btn.confirm { color: var(--accent); }
  .jz-l { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  @media (prefers-reduced-motion: reduce) { .job-li.swipe-on .job { transition: none; } }
  /* No stray hairline under a day's last row (the next day-group draws its own). */
  .job-li:last-child, .job-li:has(+ .day-group) { border-bottom: none; }
  .job-li .job { flex: 1; min-width: 0; width: auto; }
  .jsel {
    flex: 0 0 auto;
    align-self: center;
    position: relative;
    width: 22px; height: 22px;
    border-radius: 6px;
    border: 1.5px solid var(--line-3);
    background: var(--fill-rest);
    color: #fff;
    display: inline-flex; align-items: center; justify-content: center;
    cursor: pointer;
    opacity: 0.30;
    transition: opacity var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  /* 44px hit area around the 22px visual box — grows into the gutter, not
     over the job button to its right. */
  .jsel::before { content: ''; position: absolute; inset: -11px -4px -11px -18px; }
  @media (hover: hover) { .job-li:hover .jsel { opacity: 1; } }
  /* Touch has no hover — the checkbox must be visible, not a hover reveal.
     And every bulk-bar control pads out to the 44px thumb minimum. */
  @media (hover: none), (any-pointer: coarse) {
    .jsel { opacity: 1; display: none; }
    .job-li.selecting .jsel { display: inline-flex; }
    /* No hover on touch — the chevron would be dead weight in a row that is
       already entirely tappable. Same rule on Quotes. */
    .r-go { display: none; }
    .bb-btn { min-height: 44px; }
    .bb-menu-item { min-height: 44px; display: flex; align-items: center; }
  }
  @media (hover: hover) {
    .jsel:hover { border-color: var(--accent); }
  }
  .job-li.is-sel .jsel { opacity: 1; background: var(--accent); border-color: var(--accent); }
  .job-li.is-sel .job { background: var(--accent-fill); }

  .bulkbar {
    position: fixed;
    left: 50%;
    /* The 0px fallback is not decoration: `env()` with no fallback makes the
       whole calc() invalid on any engine that doesn't know the variable, which
       drops `bottom` entirely and un-pins the bar. Every other safe-area call
       in this file and in Calendar already passes it. */
    bottom: calc(var(--s-5) + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%);
    z-index: var(--z-fab);
    display: flex; align-items: center; gap: var(--s-4);
    padding: 8px 10px 8px var(--s-5);
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 12px 32px -12px rgba(0,0,0,0.6);
    animation: bulkIn 240ms var(--ease-spring);
  }
  @keyframes bulkIn { from { opacity: 0; transform: translate(-50%, 12px); } to { opacity: 1; transform: translate(-50%, 0); } }
  /* Reduced motion: the bar and its menu appear in place — no slide, no
     spring. (The skeleton pulse already has its own fallback below.) */
  @media (prefers-reduced-motion: reduce) {
    .bulkbar, .bb-menu { animation: none; }
  }
  .bb-count { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; }
  /* The qualifier, one ink step down: it explains the count, it is not part
     of it. Muted so the bar still reads as "N selected" at a glance. */
  .bb-hidden { color: var(--ink-3); font-weight: 500; margin-left: 5px; }
  .bb-actions { display: flex; align-items: center; gap: 6px; }
  .bb-assign { position: relative; }
  .bb-btn {
    appearance: none;
    display: inline-flex; align-items: center; gap: 6px;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-0);
    background: rgba(255,255,255,0.06);
    border: 1px solid var(--line-2);
    padding: 8px 14px; border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .bb-btn:hover:not(:disabled) { background: var(--accent-fill); border-color: var(--accent-edge); color: #fff; }
  }
  /* Busy is a WORD on the button's own face ("Assigning…"), not a dimmer:
     the control keeps its full contrast and the cursor says work is running. */
  .bb-btn:disabled { cursor: progress; }
  .bb-ghost { background: transparent; border-color: transparent; color: var(--ink-2); }
  @media (hover: hover) {
    .bb-ghost:hover:not(:disabled) { color: var(--ink-0); background: var(--fill-hover); }
  }
  .bb-menu {
    position: absolute;
    bottom: calc(100% + 8px); left: 0;
    min-width: 180px;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    padding: 5px;
    box-shadow: 0 20px 50px -14px rgba(0,0,0,0.7);
    display: flex; flex-direction: column; gap: 2px;
    max-height: 280px; overflow-y: auto;
    animation: bulkIn 160ms var(--ease-out);
  }
  .bb-menu-item {
    appearance: none; text-align: left;
    font: inherit; font-size: var(--t-sm); font-weight: 600;
    color: var(--ink-1); background: transparent; border: none;
    padding: 8px 12px; border-radius: var(--r-sm); cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .bb-menu-item:hover { background: var(--accent-fill); color: #fff; }
  }
  .bb-menu-clear { color: var(--ink-3); border-top: 1px solid var(--line); margin-top: 2px; }
  .bb-menu-empty { padding: 8px 12px; font-size: var(--t-xs); color: var(--ink-3); font-style: italic; }

  /* THE clearance formula, at the breakpoint where the tab bar appears. The
     bulk bar is fixed, so the bar is drawn over it — and this lift used to
     start at 720 with a hand-guessed 80px, which parked "Assign · Complete ·
     Delete" UNDER the tab bar for the whole 721-960px band. Deleting four
     selected jobs by feel is not a thing anyone should be asked to do.
     The bar is centred on the viewport, so its width also has to clear twice
     the larger side inset or a landscape cutout eats the count. */
  @media (max-width: 960px) {
    .bulkbar {
      bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px) + var(--s-3));
      max-width: 92vw;
      max-width: min(92vw, calc(100vw - 2 * max(env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px))));
    }
  }
  @media (max-width: 720px) {
    .bulkbar {
      flex-wrap: wrap;
      row-gap: var(--s-2);
      justify-content: center;
    }
    .bb-btn { min-height: 44px; }
    .bb-menu-item { min-height: 44px; display: flex; align-items: center; }
  }
  .job:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .job-date { display: flex; flex-direction: column; align-items: center; gap: 1px; }
  .jd-day { font-size: var(--t-lg); font-weight: 600; letter-spacing: -0.03em; line-height: 1; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .jd-mon { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }

  /* Cleaner monogram — flat per-name swatch (or a crew glyph when no cleaner
     is assigned, which doubles as an "orphan" cue). Its tooltip names the
     cleaner now that the row no longer repeats the name as a chip. */
  .job-mono {
    width: 38px; height: 38px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    color: #fff;
    box-shadow: 0 0 0 1px rgba(255,255,255,0.08) inset;
    flex-shrink: 0;
  }

  /* ─── Row anatomy (cockpit vocabulary): identity | facts | trailing numbers.
     The facts column is the only elastic one and always truncates first, so a
     long address can never push the money off the right rail. */
  .r-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .r-line { display: flex; gap: var(--s-3); align-items: baseline; min-width: 0; }
  /* Row identity at --t-base on every cockpit list AND on JobRow — the name is
     the thing being read, not a label. (It was 12.5px here and 14px on the
     dashboard's JobRow, so the same client rendered at two sizes.) */
  .r-name { font-weight: 600; font-size: var(--t-base); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ink-0); min-width: 0; }
  .job-time {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    font-weight: 600;
    flex-shrink: 0;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .job-time :global(svg) { opacity: 0.55; }
  /* Flex line — text-overflow:ellipsis does nothing on a flex container, so
     the children truncate individually and the line shrinks in its grid cell
     (was hard-clipping the address on mobile). */
  .r-meta { font-size: var(--t-xs); color: var(--ink-2); white-space: nowrap; overflow: hidden; display: flex; gap: 6px; min-width: 0; }
  .r-meta > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .job-addr { color: var(--ink-3); flex-shrink: 1; }
  .job-crew { color: var(--ink-2); white-space: nowrap; }
  .r-meta > span + .job-crew::before { content: '·'; margin-right: 6px; color: var(--ink-4); }
  /* The separator is drawn, not typed, so the address can take its own line
     on a phone without dragging a stray middot to the front of it. */
  .r-meta > span + .job-addr::before { content: '·'; margin-right: 6px; color: var(--ink-4); }
  .job-knows { display: block; margin-top: 4px; }

  .r-trail { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; justify-content: flex-end; min-width: 0; }

  /* ─── In-flight stage ───
     Same geometry as StatusPill so the trailing rail keeps its rhythm when a
     row swaps one for the other mid-day. Cobalt edge + static ring while it's
     today's work; amber once the day has passed and it was never closed out. */
  .stage {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-0);
    background: transparent;
    border: none;
    padding: 4px 0;
    border-radius: 0;
    white-space: nowrap;
    line-height: 1;
  }
  .stage-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--cwc-cobalt-2);
    flex: none;
  }
  .stage-at {
    color: var(--ink-3);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  /* Stuck is the amber dot, not an amber ring. */
  .stage.is-stuck .stage-dot { background: var(--amber); }

  /* THE money column — identical treatment on all four cockpit pages:
     ink-first, 600, tabular, tight-tracked, right-aligned on a shared rail. */
  .r-amt {
    font-weight: 600;
    color: var(--ink-0);
    font-size: var(--t-md);
    min-width: 84px;
    text-align: right;
    letter-spacing: -0.02em;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  /* Reserved action slot — present in EVERY row at all times so nothing
     reflows when the chevron brightens on hover. */
  .r-go {
    flex: 0 0 20px;
    display: inline-flex;
    justify-content: flex-end;
    color: var(--ink-4);
    transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    /* No hover nudge on the chevron — colour is the affordance. */
    .job:hover .r-go { color: var(--ink-1); }
  }

  /* Warn flags — the only signals that earn row space (sold channel missing,
     cash collector missing, done-but-unpaid). A tone dot + short text, never
     another filled capsule stacked beside the status pill. */
  .flag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--amber);
    white-space: nowrap;
  }
  .flag-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }
  /* The two AUDIT flags (pick channel / no collector) step up to the muted
     red: their insight panels are tone="negative" and CashBadge paints the
     same orphan state red on every other surface — one fact, one colour.
     Amber stays for the softer warns (unpaid, left open). */
  .flag.neg { color: var(--ink-0); font-weight: 600; }
  .flag.neg .flag-dot { background: var(--red); }

  /* ═══════════ EMPTY STATE ═══════════
     Deleted, on purpose. This page carried its own `.empty` / `.empty-head` /
     `.empty-sub` / `.empty-act` — a weaker copy of `lib/EmptyState.svelte`
     with no live region, no kind weighting, no <420px CTA stack, and a
     hardcoded rgba(59,130,246,0.18) hover literal where a token belongs. The
     block now renders through the shared component. */

  /* ═══════════ LOADING ═══════════
     The local `.skeleton/.sk-row/.sk-bar/.sk-avatar` block and its own
     `sk-pulse` keyframe are gone: `lib/ListSkeleton.svelte` is the one
     list-shaped loading state, on the same column tracks this row uses, with
     the one opacity pulse and the one live status line. */

  /* ═══════════ RESPONSIVE ═══════════
     The .bento grid collapses to one column < 900px (app.css). Here we reflow
     the header's internal pieces + the job row so the dispatch board stays
     scannable on phones, keeping 44px tap targets. */
  @media (max-width: 900px) {
    .cmd-head-right { align-items: stretch; width: 100%; }
  }

  /* ─── Phone-first (≤720px). Stack the head row; compress the progress
     readout to one horizontal strip; turn both pill rows into edge-faded
     sideways scrollers (the app.css .filters pattern) so the board starts
     inside the first screen instead of under a wall of wrapped chips. */
  @media (max-width: 720px) {
    .cb-head-row { flex-direction: column; align-items: stretch; }
    /* Primary CTA is a NORMAL PILL on a phone, not a full-width slab. The
       thumb path to "new job" is the FAB, which sits in the bottom third
       where the thumb already is; a full-width button at the TOP of a scroll
       is a desktop CTA wearing phone clothes, and it pushed the board down by
       a whole row. The button stays (it's the discoverable, labelled path and
       the only one on a desktop) — it just stops claiming the width. */
    /* THE PHONE HAS ONE "NEW JOB", AND IT IS THE DISC. This button used to
       stay as a compact pill under the title, which put two solid cobalt
       controls for the same verb on one screen — this one at the top of a
       scroll, the disc under the thumb. G4 allows one filled accent control
       per screen; on a phone it is the one the thumb reaches. */
    .cmd-head-right { display: none; }
    /* THE QUARTET LEAVES THE PHONE. Its four cells are four filters, and the
       chip row directly beneath carries the same four with their counts —
       so on a 375px column the board opened under 260px of numbers that are
       also buttons that are also chips. Today's figure is the sub line
       above; the list header prints the money for whatever filter is on. */
    .cmd-metrics { display: none; }

    /* The 16px search row and the one-line chip scroller are in the global
       cockpit block (app.css) at this same breakpoint. */

    /* The scope label sits above its chip row rather than stealing measure
       from it on a 375px column. Same rule on Leads. */
    .cmd-scope { flex-direction: column; align-items: stretch; gap: var(--s-2); }
  }

  @media (max-width: 560px) {
    /* The date stamp leaves the phone row: every row sits under a sticky
       day header that already names the day, so "13 Sep" was printed once
       per row under a header saying "Today". Its 44px goes to the name. */
    .job {
      grid-template-columns: 34px minmax(0, 1fr);
      gap: var(--s-3);
      row-gap: 6px;
    }
    .job-date { display: none; }
    .job-mono { width: 34px; height: 34px; align-self: start; margin-top: 1px; }
    /* The status line hangs under the name — no hairline of its own inside
       the row (it drew a rule between a job's name and its own status, one
       row-divider too many). */
    .job-side {
      grid-column: 2;
      justify-content: flex-start;
      padding: 0;
      margin: 0;
      border-top: none;
      gap: 6px;
    }
    .r-amt { min-width: 0; margin-left: auto; font-size: var(--t-base); }
    /* Service and address each get a line: side by side at 375 they were
       "Exterior W… · 336 Hume St, Blue M…" — neither one readable. */
    .r-meta { flex-wrap: wrap; row-gap: 2px; }
    .job-addr { flex-basis: 100%; }
    .r-meta > span + .job-addr::before { display: none; }
    .r-go { display: none; }
    .day-group { padding: var(--s-3) var(--s-2) 6px; flex-wrap: wrap; row-gap: var(--s-1); }
    /* The busiest day used to have the least readable header: .dg-meta is a
       nowrap inline-flex with no min-width, so its min-content width is its
       full width and only the date could give — a day carrying an
       in-progress, an unconfirmed and a done count starved 'Wed Sep 17' down
       to roughly one word. The meta takes its own line instead and the label
       gets the whole row. The truncation rail stays as a backstop; with the
       meta wrapped away it never fires. */
    /* Day header on a phone: the day on the left, its money on the right, on
       ONE line — "Today" over a lone "$1,390" on a second line was a header
       two lines tall to say two words. A busy day's extra facts (to confirm,
       done) wrap inside the meta, right-aligned, instead of starving the
       date: the meta's items are atomic and the meta itself may wrap. */
    .dg-left { flex: 0 1 auto; min-width: 0; }
    .dg-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .dg-meta { flex: 1 1 auto; justify-content: flex-end; flex-wrap: wrap; white-space: normal; row-gap: 2px; min-width: 0; }
    .dg-meta > span { white-space: nowrap; }
    .dg-count { display: none; }
    /* The stage keeps its word; the since-stamp folds into the tooltip.
       "On site" is the answer, "2:14 p.m." is the footnote. */
    .stage-at { display: none; }
  }

  /* Tightest phones — the 375–430px daily-driver band. Trim gutters, give
     the wrapped signal row the full width, pin the bulk bar to a stable
     near-full-width footprint. */
  @media (max-width: 480px) {
    .cmd-metric { padding: var(--s-2) var(--s-3); }
    .job { padding: var(--s-3) var(--s-2); }
    .job-side { padding-left: 0; }
    .bulkbar {
      width: calc(100vw - var(--s-4) * 2);
      max-width: none;
      justify-content: space-between;
    }
  }
  /* 721–960 (a tablet) has the quick-add disc too, so the page's own filled
     New button would be a second primary for the same verb — same call as
     the phone block above. */
  @media (max-width: 960px) { .cmd-head-right { display: none; } }
</style>
