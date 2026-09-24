<script>
  import {
    store, scopedJobs, patchData,
    createJob, deleteJob, rescheduleJob, updateJob, canManage, bookSeriesOccurrence
  } from '../lib/store.svelte.js';
  // `drills` / `lastOpened` are READ here, not only written: the job block you
  // opened stays marked while the sheet is up and after it closes. Same
  // contract Jobs.svelte and Clients.svelte already paint (`.is-open` /
  // `.is-seen` in the stylesheet below).
  import { drills, lastOpened, openJob, openClient, openCommercial, openWeek, openMonth } from '../lib/drills.svelte.js';
  import { recall, rememberAll } from '../lib/viewMemory.js';
  import JobDots from '../lib/JobDots.svelte';
  import { freqLabel } from '../lib/recurring.js';
  import { isJobDone, isJobPaid, isJobCash } from '../lib/pay.js';
  import { weather, weatherFor, loadWeather } from '../lib/weather.svelte.js';
  import CashBadge from '../lib/CashBadge.svelte';
  import { money, compactNum, fmtTime, todayISO, colorFor, initials, displayCleaner, relativeDay } from '../lib/format.js';
  import { phoneMatches } from '../lib/comms.svelte.js';
  import { toast } from '../lib/toast.svelte.js';
  import { haptic, HAPTIC } from '../lib/haptics.js';
  import Icon from '../lib/Icon.svelte';
  import TextField from '../lib/TextField.svelte';
  import Panel from '../lib/Panel.svelte';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  import DaySheet from '../lib/DaySheet.svelte';
  import ChaseQueue from '../lib/ChaseQueue.svelte';
  import { onMount, tick } from 'svelte';
  import { serviceTitleLabel, defaultService, defaultJobHours } from '../lib/trades.js';
  import Metric from '../lib/Metric.svelte';
  import SegmentedTabs from '../lib/SegmentedTabs.svelte';
  import * as identity from '../lib/business.js';

  // bookClientAt() writes this straight into a persisted job row via
  // createJob(), and from there onto the customer's invoice and the {service}
  // SMS token — so it resolves rather than being a compiled trade name. It
  // resolves to exactly 'Window Cleaning' for CWC, so nothing this calendar
  // books changes. See the long note in store.svelte.js.
  // defaultService() comes from trades.js, which is where the canonical
  // definition already lives (trades.js:1346). This line used to reach for
  // `business.js`'s `defaultService`, which HAS NEVER EXISTED -- the optional
  // chain hid it and the fallback happened to be exactly right, so nothing
  // broke, but Rollup warned on every build and business.js's own header
  // says trade vocabulary belongs in the trade seam, not the identity seam.

  const today = $derived(todayISO());

  // Scoped jobs — manager view (admin + sales) sees all, cleaner sees own.
  // Calendar shows CWC (Collingwood Window Cleaning) work only — contractor
  // sub-jobs (Dazzle, Northern) are financial tracking artifacts, not real
  // scheduling. They live on /contractors and roll up there. If they leaked
  // into the calendar they'd clutter Sam's actual day view with houses he
  // doesn't dispatch.
  const visibleJobs = $derived(
    (canManage() ? store.jobs : scopedJobs()).filter(j => !j.contractorId)
  );
  // "isAdmin" here gates scheduling (drag, tap-to-move, book) and add
  // affordances. Promote sales to the same level — Ian needs to schedule the
  // leads he sells.
  const isAdmin = $derived(canManage());
  // Brand-new WORKSPACE, not an empty day — see EmptyState.isDayOne. A quiet
  // Tuesday in a five-year-old book must never be handed a tutorial.
  const dayOne = $derived(isDayOne(store));

  // ─── Local date helpers ───────────────────────────────────────────────
  // Every date on this page is a LOCAL calendar day. `new Date(iso)` alone
  // parses as UTC midnight and lands a day early west of Greenwich, so every
  // parse goes through local noon.
  function isoOf(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function parseDay(iso) { return new Date(iso + 'T12:00:00'); }
  // A project's window as a person says it: "Sep 12 – 17", "Sep 28 – Oct 3".
  // The ISO pair ("2026-09-12 → 2026-09-17") was the database talking.
  function spanLabel(a, b) {
    const da = parseDay(a), db = parseDay(b);
    if (isNaN(da) || isNaN(db)) return a + ' – ' + b;
    const mon = (d) => d.toLocaleDateString('en-CA', { month: 'short' });
    return da.getMonth() === db.getMonth() && da.getFullYear() === db.getFullYear()
      ? mon(da) + ' ' + da.getDate() + ' – ' + db.getDate()
      : mon(da) + ' ' + da.getDate() + ' – ' + mon(db) + ' ' + db.getDate();
  }
  function shiftISO(iso, days) {
    const d = parseDay(iso);
    d.setDate(d.getDate() + days);
    return isoOf(d);
  }

  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // WHERE YOU ARE ON A CALENDAR IS THE WHOLE VIEW, and this page threw it
  // away on every exit. The route is lazily mounted (App.svelte), so leaving
  // it unmounts the component and every one of these resets to the literal:
  // Sam pages forward to November to lay out next month's work, taps a job,
  // the drill sends him to the client, he comes back — and he is looking at
  // August, on today, with the month he was planning three clicks away. That
  // is the single most expensive place in the app to lose your position,
  // because the thing you lose is not a filter, it is a DATE you were
  // reasoning about.
  //
  // Jobs and Clients have had this since lib/viewMemory.js landed; the
  // scheduling surface — the one page whose entire state is "which day" — was
  // the one that never got it. Same module, same rules: scalars only, module
  // Map (a reload is a new session and lands you back on today), one effect.
  //
  // `cursor` is stored as its two scalars rather than the object, because the
  // module refuses to remember a non-scalar (it would be a live proxy).
  // `focusDay` is deliberately NOT remembered: it is the keyboard caret, and
  // restoring a roving tabindex to a cell nobody is looking at would move
  // focus on arrival. It re-seeds from the restored `selectedDay` instead,
  // which is where the eye actually is.
  //
  // ── THE MEMORY EXPIRES WHEN IT POINTS BACKWARDS ────────────────────────
  // A remembered day is only useful while it is still a day you can DO
  // something about. This app runs on a tablet that stays open on a counter
  // and on phones that never get closed, so "the session" can easily outlive
  // the date: select Friday, the crew goes home, somebody opens the calendar
  // Saturday morning and the board restores to yesterday. On a page whose
  // whole job is putting work on days, silently resuming in the past is how a
  // job gets booked into a day that has already been and gone.
  // So the restore is all-or-nothing and only forward: if the remembered day
  // has passed, the page opens exactly as it always did — today, this month —
  // and the stale cursor goes with it rather than leaving the grid parked in
  // one month while the ledger below shows another.
  const _now = new Date();
  const _rememberedDay = recall('calendar', 'selectedDay', null);
  const _resume = _rememberedDay && _rememberedDay >= todayISO() ? _rememberedDay : null;
  let cursor = $state(
    _resume
      ? { y: recall('calendar', 'cursorY', _now.getFullYear()), m: recall('calendar', 'cursorM', _now.getMonth()) }
      : { y: _now.getFullYear(), m: _now.getMonth() }
  );
  const _openDay = _resume || todayISO();
  let selectedDay = $state(_openDay);
  // The keyboard's cursor through the grid. Held separately from selectedDay
  // so arrowing across the month doesn't churn the day panel on every step —
  // Enter is what commits. Rendered as the roving tabindex + focus ring.
  // Seeded from the same `_openDay` constant rather than by reading
  // `selectedDay` — reading one rune to initialise another is a snapshot the
  // compiler rightly warns about (state_referenced_locally), and the constant
  // says out loud that this is a one-time seed and not a binding.
  let focusDay = $state(_openDay);

  // Phone behaviour is driven by ONE media query so the layout breakpoint and
  // the interaction model (agenda view, tap-to-move, scroll-to-detail) can
  // never disagree.
  let isPhone = $state(false);
  let phoneMq = null;
  // Phones open on the AGENDA. A 42-cell grid at 375px is a shape, not a
  // schedule — it can tell you which week is heavy and nothing else. The
  // compact month is one tap away for exactly that job.
  // Remembered too: a dispatcher who deliberately switched to the month shape
  // on their phone was put back on the agenda every single round trip.
  let mobileView = $state(recall('calendar', 'mobileView', 'agenda')); // 'month' | 'agenda' — phone only
  let reduceMotion = false;

  // ONE effect for the page's whole view state. Fires on mount (writing back
  // what it just read — a no-op) and on every change; the last write before
  // unmount is what the next visit reads.
  //
  // `monthOpen` is NOT here on purpose: it is the phone disclosure, and
  // onCompactChange already resets it when the viewport grows past 720 so a
  // return to a phone always opens agenda-first. Remembering it would fight
  // that rule from the other side.
  $effect(() => {
    rememberAll('calendar', {
      cursorY: cursor.y,
      cursorM: cursor.m,
      selectedDay,
      mobileView
    });
  });

  // THE FLOATING-BAR CONTRACT. While something is in hand this page pins a
  // cancel bar above the tab bar on a phone — exactly where the quick-add
  // disc sits. One body class says "a bar is floating down there" and the
  // floating layer moves itself; the two never negotiate positions directly.
  // Cleaned up on unmount so leaving the page mid-lift cannot strand it.
  $effect(() => {
    document.body.classList.toggle('floating-bar', !!lift);
    return () => document.body.classList.remove('floating-bar');
  });

  // ─── AGENDA-FIRST (≤720px) ─────────────────────────────────────────────
  // 720 is the app's phone-recomposition breakpoint (app.css breakpoint law),
  // and below it this page inverts: the DAY PANEL is the body, a horizontal
  // week scrub is the picker, and the month grid collapses behind a toggle.
  //
  // Why this matters more here than anywhere else: the month grid's cells are
  // ~50px on a 375px phone — under the 44px thumb floor once you account for
  // the padding — and it sat ABOVE the only surface that answers a question
  // ("what is actually happening that day"). Every tap therefore fired a
  // scroll-into-view to drag you down to the answer, and every back-swipe
  // pogoed you up again. Making the answer the body deletes the pogo instead
  // of animating it.
  // Seeded at init, not in onMount: this flag decides the page's reading
  // ORDER, and resolving it a frame late would paint the month grid first and
  // then shove the ledger over it on every single visit.
  const COMPACT_MQ = '(max-width: 720px)';
  let compact = $state(
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia(COMPACT_MQ).matches
      : false
  );
  let compactMq = null;
  // The month section's disclosure. Only consulted ≤720 — above it the month
  // is the page and there is nothing to disclose.
  let monthOpen = $state(false);
  let stripEl = $state(null);

  // Brain sheets — DaySheet opens for the SELECTED day (quiet button in the
  // day panel header, or the palette's 'open:daysheet' event). ChaseQueue is
  // the admin chase work queue behind 'open:chasequeue'. Same window
  // CustomEvent rail as quickadd:job → QuickAdds; the Dashboard listens for
  // the same two events on its surface.
  let daySheetOpen = $state(false);
  let chaseOpen = $state(false);
  let dayPanelEl = $state(null);

  onMount(() => {
    const onDaySheet = () => { daySheetOpen = true; };
    const onChase = () => { if (canManage()) chaseOpen = true; };
    window.addEventListener('open:daysheet', onDaySheet);
    window.addEventListener('open:chasequeue', onChase);
    window.addEventListener('keydown', onWindowKey);
    // The forecast powers the day cells, the readiness strip and the day
    // panel verdict. loadWeather() never throws and self-throttles.
    loadWeather();
    try {
      phoneMq = window.matchMedia('(max-width: 900px)');
      isPhone = phoneMq.matches;
      phoneMq.addEventListener('change', onPhoneChange);
      compactMq = window.matchMedia(COMPACT_MQ);
      compact = compactMq.matches;
      compactMq.addEventListener('change', onCompactChange);
      reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) {}
    return () => {
      window.removeEventListener('open:daysheet', onDaySheet);
      window.removeEventListener('open:chasequeue', onChase);
      window.removeEventListener('keydown', onWindowKey);
      try { phoneMq?.removeEventListener('change', onPhoneChange); } catch (_) {}
      try { compactMq?.removeEventListener('change', onCompactChange); } catch (_) {}
      // The pointer-drag listeners below are attached on pointerdown and only
      // detached on pointerup/pointercancel. If the calendar unmounts mid-drag
      // (a drill opens, the route changes, the tab bar is tapped) they outlive
      // the component: window keeps four dead handlers per drag, and
      // body.userSelect stays locked to 'none' app-wide.
      window.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', pointerUp);
      window.removeEventListener('pointercancel', pointerCancel);
      clearLongPress();
      if (typeof document !== 'undefined') document.body.style.userSelect = '';
    };
  });
  function onPhoneChange(e) { isPhone = e.matches; }
  // Growing back past 720 hands the month grid its own page again; the
  // disclosure resets so returning to a phone always opens agenda-first.
  function onCompactChange(e) { compact = e.matches; if (!e.matches) monthOpen = false; }
  // The switch only exists on a phone, and the desktop branch ignores
  // mobileView entirely — so growing past the breakpoint hands the month back
  // on its own, with no effect writing state behind the owner's back.
  function setMobileView(v) { mobileView = v; }

  // ─── The lift: ONE state for "something is in hand" ────────────────────
  // Three gestures can pick a job (or a roster client) up, and they used to
  // be two independent state machines with different rules:
  //
  //   · mouse/pen drag        → mode 'drag'   (floating ghost follows cursor)
  //   · touch long-press      → mode 'armed'  (tap a target to place it)
  //   · the Move button / Space on a focused job → mode 'armed'
  //
  // TOUCH DRAG NEVER WORKED. The pointer machine below needs a continuous
  // stream of pointermove events, and a finger dragging over a scrollable
  // page gets `pointercancel` the moment the browser claims the gesture for
  // scrolling. Pinning `touch-action: none` on job cards to stop that would
  // make the day ledger unscrollable on a phone. So touch no longer pretends
  // to drag: a long press ARMS the job, and the next tap places it. That path
  // is also the keyboard path, so reschedule-without-a-mouse exists for the
  // first time.
  //
  // { kind: 'job'|'client', id, src?, label, mode: 'drag'|'armed' }
  let lift = $state(null);
  let dropTarget = $state(null);   // iso of the cell under the pointer / armed hover
  let hourDropTarget = $state(null);
  let trashHot = $state(false);

  const armed = $derived(lift?.mode === 'armed' ? lift : null);
  const liftHint = $derived.by(() => {
    if (!lift) return '';
    const verb = lift.kind === 'job' ? 'move it to' : 'book it into';
    return lift.mode === 'armed'
      ? `Pick a day or an hour to ${verb}`
      : `Drop on a day to ${lift.kind === 'job' ? 'reschedule' : 'book'}`;
  });

  // Client picker
  let clientQ = $state('');

  const monthLabel = $derived.by(() => {
    const d = new Date(cursor.y, cursor.m, 1);
    return d.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
  });
  function shift(d) {
    let m = cursor.m + d, y = cursor.y;
    while (m < 0)  { m += 12; y--; }
    while (m > 11) { m -= 12; y++; }
    cursor = { y, m };
  }
  // ─── Swipe between months (touch) ───────────────────────────────────
  // The phone gesture for "next month" is a sideways swipe on the grid; the
  // arrow buttons stay for everyone else. Passive listeners and no
  // preventDefault: a vertical drag is the page's scroll and is never
  // fought. The gesture locks horizontal only after 24px of mostly-sideways
  // travel, and bails for good the moment it reads as vertical. Taps on days
  // are untouched — a tap never travels far enough to lock.
  function monthSwipe(node) {
    let x0 = 0, y0 = 0, id = null, locked = false, dead = false;
    function start(e) {
      if (e.touches.length !== 1 || lift) { dead = true; return; }
      const t = e.touches[0];
      id = t.identifier; x0 = t.clientX; y0 = t.clientY; locked = false; dead = false;
    }
    function move(e) {
      if (dead || locked) return;
      let t = null;
      for (const c of e.touches) if (c.identifier === id) { t = c; break; }
      if (!t) return;
      const dx = t.clientX - x0, dy = t.clientY - y0;
      if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { dead = true; return; }
      if (Math.abs(dx) >= 24 && Math.abs(dx) > Math.abs(dy) * 2) locked = true;
    }
    function end(e) {
      if (dead || !locked) { dead = false; locked = false; return; }
      let t = null;
      for (const c of e.changedTouches) if (c.identifier === id) { t = c; break; }
      locked = false;
      if (!t) return;
      const dx = t.clientX - x0;
      if (Math.abs(dx) < 56) return;
      haptic(HAPTIC.cross);
      shift(dx < 0 ? 1 : -1);
    }
    node.addEventListener('touchstart', start, { passive: true });
    node.addEventListener('touchmove', move, { passive: true });
    node.addEventListener('touchend', end, { passive: true });
    node.addEventListener('touchcancel', end, { passive: true });
    return { destroy() {
      node.removeEventListener('touchstart', start);
      node.removeEventListener('touchmove', move);
      node.removeEventListener('touchend', end);
      node.removeEventListener('touchcancel', end);
    } };
  }
  function goToday() {
    const n = new Date();
    cursor = { y: n.getFullYear(), m: n.getMonth() };
    selectedDay = todayISO();
    focusDay = todayISO();
  }
  // The tab bar's "you are already here" tap (Shell.go): the Calendar comes
  // home to today, then lets Shell bring the scroller to the top.
  $effect(() => {
    const onRetap = (e) => { if (e?.detail?.path === '/calendar') goToday(); };
    window.addEventListener('tab:retap', onRetap);
    return () => window.removeEventListener('tab:retap', onRetap);
  });

  const cells = $derived.by(() => {
    const first = new Date(cursor.y, cursor.m, 1);
    const firstWeekday = first.getDay();
    const start = new Date(first);
    start.setDate(1 - firstWeekday);
    const out = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      out.push({
        iso: isoOf(d),
        dom: d.getDate(),
        inMonth: d.getMonth() === cursor.m,
        isToday: isoOf(d) === today,
        isWeekend: d.getDay() === 0 || d.getDay() === 6
      });
    }
    return out;
  });
  // Six rows of seven. The wrappers carry role="row" (a bare grid of
  // gridcells is invalid ARIA) and `display: contents`, so the CSS grid still
  // tiles the cells edge to edge with no gutter — see the note on `.grid`.
  const weeks = $derived.by(() => {
    const out = [];
    for (let w = 0; w < 6; w++) out.push(cells.slice(w * 7, w * 7 + 7));
    return out;
  });

  // Index jobs / commercial by date. $derived.by so the Map is cached and
  // each grid cell does an O(1) lookup instead of re-running the full
  // grouping loop (was O(jobs × cells) on every render).
  const jobsByDate = $derived.by(() => {
    const m = new Map();
    for (const j of visibleJobs) {
      if (!j.date) continue;
      if (!m.has(j.date)) m.set(j.date, []);
      m.get(j.date).push(j);
    }
    for (const arr of m.values()) arr.sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
    return m;
  });
  const commercialByDate = $derived.by(() => {
    const m = new Map();
    for (const cj of store.commercialJobs) {
      if (!cj.scheduleStart) continue;
      const s = new Date(cj.scheduleStart + 'T12:00:00');
      const e = new Date((cj.scheduleEnd || cj.scheduleStart) + 'T12:00:00');
      // Cap the span — a malformed scheduleEnd (e.g. a year typo) would
      // otherwise build a multi-thousand-entry map and freeze the tab.
      for (let d = new Date(s), i = 0; d <= e && i < 60; d.setDate(d.getDate() + 1), i++) {
        const iso = isoOf(d);
        if (!m.has(iso)) m.set(iso, []);
        m.get(iso).push(cj);
      }
    }
    return m;
  });

  // Per-day rollups in one pass so each of the 42 grid cells is a pure
  // O(1) lookup (was five filter/reduce passes per cell per render).
  //
  // `unassigned` and `unconfirmed` are the two facts that decide whether a day
  // is actually READY to run. Nobody assigned means nobody is going;
  // unconfirmed means the customer hasn't said yes. Both belong on the month
  // view — they're the reason you'd open a day at all.
  const dayStats = $derived.by(() => {
    const m = new Map();
    for (const [iso, arr] of jobsByDate) {
      let total = 0, cashTotal = 0, cashCount = 0, unassigned = 0, unconfirmed = 0, done = 0;
      const cleaners = [];
      for (const j of arr) {
        total += Number(j.total) || 0;
        if (isJobCash(j)) { cashTotal += Number(j.total) || 0; cashCount++; }
        const finished = isJobDone(j);
        if (finished) done++;
        // A finished job needs no confirmation — it already happened.
        else if (j.status !== 'confirmed') unconfirmed++;
        // No crew on the job = nobody is going. On a dispatch board that is
        // the one thing that has to be visible from the month view.
        if (j.cleaner) {
          if (!cleaners.includes(j.cleaner)) cleaners.push(j.cleaner);
        } else if (!finished) {
          unassigned++;
        }
      }
      m.set(iso, {
        count: arr.length, total, cashTotal, cashCount, cleaners,
        unassigned, unconfirmed, done,
        ready: unassigned === 0 && unconfirmed === 0
      });
    }
    return m;
  });

  // ─── Recurring: what is DUE to be booked ──────────────────────────────
  // A series is a standing plan, not a job. Nothing auto-books — these render
  // as GHOSTS (dashed, ink-3) on the day they're due, and one tap accepts.
  const activeSeries = $derived(
    canManage() ? (store.recurringSeries || []).filter(s => s?.active && s.nextDate) : []
  );
  const seriesByDate = $derived.by(() => {
    const m = new Map();
    for (const s of activeSeries) {
      const d = String(s.nextDate).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (!m.has(d)) m.set(d, []);
      m.get(d).push(s);
    }
    return m;
  });
  // Overdue plans have already missed their date. They stay bookable onto any
  // day from today forward — that's the whole point of surfacing them.
  const overdueSeries = $derived(activeSeries.filter(s => String(s.nextDate).slice(0, 10) < today));

  const selectedJobs = $derived(jobsByDate.get(selectedDay) || []);
  const selectedCommercial = $derived(commercialByDate.get(selectedDay) || []);
  const selectedTotal = $derived(selectedJobs.reduce((s, j) => s + (Number(j.total) || 0), 0));

  // Ghosts for the selected day: plans due EXACTLY here, plus overdue plans
  // whenever we're looking at today or later.
  //
  // (The old rule was `nextDate <= selectedDay`, which meant paging to
  // October made every plan due before October read as "due" on whatever day
  // you happened to click. A plan due in six weeks is not due today.)
  const selectedGhosts = $derived.by(() => {
    if (!canManage()) return [];
    const seen = new Set();
    const out = [];
    for (const s of (seriesByDate.get(selectedDay) || [])) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push({ series: s, overdue: false });
    }
    if (selectedDay >= today) {
      for (const s of overdueSeries) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        out.push({ series: s, overdue: true });
      }
    }
    return out;
  });

  // ─── Presentational-only derives (no new data math) ───────────────────
  const selectedStats = $derived(dayStats.get(selectedDay) || null);
  const selectedConfirmed = $derived(selectedJobs.filter(j => j.status === 'confirmed').length);
  const selectedDone      = $derived(selectedJobs.filter(isJobDone).length);
  const isSelectedToday   = $derived(selectedDay === today);
  const selectedWx        = $derived(weatherFor(selectedDay));

  const selectedLabel = $derived.by(() => {
    const d = parseDay(selectedDay);
    return d.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  });

  // The day-empty button says which day it books, in the same words the rest
  // of the app uses for a date. relativeDay() answers "Today" / "Tomorrow" /
  // "Yesterday" / "Friday" / "Sat, Sep 20" — the first three are adverbs and
  // take no preposition, the rest are nouns and do. (Yesterday is reachable:
  // the board backfills a stop somebody actually did.) It never returns ''
  // for a day that parsed, so there is no fallback branch to write.
  const DAY_ADVERBS = ['Today', 'Tomorrow', 'Yesterday'];
  const bookHereLabel = $derived.by(() => {
    const rel = relativeDay(selectedDay);
    if (DAY_ADVERBS.includes(rel)) return 'Book a job ' + rel.toLowerCase();
    return 'Book a job on ' + (rel || selectedLabel);
  });

  // ─── Readiness: "is tomorrow actually ready?" ──────────────────────────
  // The one question the month view could never answer without opening a day.
  // Jobs on the board, money on the board, the gaps that would sink the
  // morning (nobody assigned / customer never confirmed), and the forecast.
  function readinessOf(iso) {
    const s = dayStats.get(iso);
    const comm = (commercialByDate.get(iso) || []).length;
    const ghosts = (seriesByDate.get(iso) || []).length;
    const gaps = [];
    if (s?.unassigned)  gaps.push(`${s.unassigned} unassigned`);
    if (s?.unconfirmed) gaps.push(`${s.unconfirmed} unconfirmed`);
    const jobs = s?.count || 0;
    return {
      iso,
      jobs, comm, ghosts,
      total: s?.total || 0,
      gaps,
      wx: weatherFor(iso),
      state: (jobs + comm) === 0 ? 'clear' : (gaps.length ? 'gap' : 'ready')
    };
  }
  const tomorrowISO = $derived(shiftISO(today, 1));
  const tomorrow = $derived(readinessOf(tomorrowISO));
  const tomorrowLine = $derived.by(() => {
    const t = tomorrow;
    if (t.state === 'clear') {
      return t.ghosts > 0
        ? `Nothing booked · ${t.ghosts} recurring plan${t.ghosts === 1 ? '' : 's'} due`
        : 'Nothing booked';
    }
    const bits = [];
    if (t.jobs) bits.push(`${t.jobs} job${t.jobs === 1 ? '' : 's'}`);
    if (t.comm) bits.push(`${t.comm} commercial`);
    // A day of commercial blocks alone carries no per-day money (the
    // project holds it), and "· $0" read as work for nothing.
    if (t.total > 0) bits.push(money(t.total));
    return bits.join(' · ');
  });

  // ─── Command-band derives (presentational only) ───────────────────────
  const heroEyebrow = $derived(
    parseDay(today).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' })
  );
  const todayStats = $derived(dayStats.get(today) || { count: 0, total: 0 });
  const weekStats = $derived.by(() => {
    const base = parseDay(today);
    const start = new Date(base);
    start.setDate(base.getDate() - base.getDay()); // Sunday of the current week
    let count = 0, total = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      for (const j of jobsByDate.get(isoOf(d)) || []) { count++; total += Number(j.total) || 0; }
    }
    return { count, total };
  });
  // Month stat follows the cursor, not today — page to October and the band
  // shows what October has booked, so the nav + stat read as one instrument.
  // Months from this one to the month the board is showing — MonthDrill's anchor.
  const monthOffset = $derived.by(() => {
    const now = new Date(today + 'T12:00:00');
    return (cursor.y - now.getFullYear()) * 12 + (cursor.m - now.getMonth());
  });
  const monthStats = $derived.by(() => {
    const prefix = cursor.y + '-' + String(cursor.m + 1).padStart(2, '0');
    let count = 0, total = 0;
    for (const [iso, arr] of jobsByDate) {
      if (!iso.startsWith(prefix)) continue;
      for (const j of arr) { count++; total += Number(j.total) || 0; }
    }
    return { count, total };
  });
  const monthShort = $derived(new Date(cursor.y, cursor.m, 1).toLocaleDateString('en-CA', { month: 'short' }));
  const heroSub = $derived.by(() => {
    if (todayStats.count > 0) {
      return `${todayStats.count} job${todayStats.count === 1 ? '' : 's'} today · ${money(todayStats.total)} on the board`;
    }
    const next = [...jobsByDate.keys()].filter(iso => iso > today).sort()[0];
    if (next) {
      return 'Nothing today · next job ' + parseDay(next).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
    }
    return 'Nothing on the calendar yet';
  });

  // O(1) client lookup — replaces the store.clients.find() scans that ran
  // per rendered row and per drop handler.
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  // Lifetime job counts, cached separately so typing in the client search
  // only re-runs the filter+sort below, not this O(jobs) pass.
  const clientJobCounts = $derived.by(() => {
    const counts = new Map();
    for (const j of store.jobs) counts.set(j.clientId, (counts.get(j.clientId) || 0) + 1);
    return counts;
  });

  // Client list (filtered + ranked by lifetime job count)
  const clientsRanked = $derived.by(() => {
    const counts = clientJobCounts;
    const term = clientQ.trim().toLowerCase();
    let arr = store.clients.slice();
    if (term) {
      arr = arr.filter(c =>
        (c.name || '').toLowerCase().includes(term) ||
        phoneMatches(c.phone, term) ||
        (c.address || '').toLowerCase().includes(term)
      );
    }
    arr.sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0) || (a.name || '').localeCompare(b.name || ''));
    return arr.slice(0, 60);
  });

  // ─── Agenda (phone) ───────────────────────────────────────────────────
  // A month grid on a 375px phone can hold a number and two dots per cell —
  // enough to spot a heavy week, not enough to run one. The agenda is the
  // honest alternative: a rolling list of the days that actually have work,
  // in order, with the stops readable and reschedulable in place. Today and
  // tomorrow are always present even when empty, because "nothing tomorrow"
  // is itself the answer to the question the page exists to answer.
  const AGENDA_DAYS = 45;
  const agenda = $derived.by(() => {
    const out = [];
    for (let i = 0; i < AGENDA_DAYS; i++) {
      const iso = shiftISO(today, i);
      const jobs = jobsByDate.get(iso) || [];
      const comm = commercialByDate.get(iso) || [];
      const ghosts = seriesByDate.get(iso) || [];
      if (i > 1 && !jobs.length && !comm.length && !ghosts.length) continue;
      out.push({
        iso, jobs, comm, ghosts,
        stats: dayStats.get(iso) || null,
        wx: weatherFor(iso),
        label: relativeDay(iso) || parseDay(iso).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' }),
        sub: parseDay(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })
      });
    }
    return out;
  });

  // ─── The week scrub (≤720 only) ───────────────────────────────────────
  // Dashboard's WeekStrip vocabulary, re-cut for a board that has to reach
  // any day rather than the next fortnight: day-of-week, day number, one dot
  // per job, the count, and one amber dot when the day isn't ready.
  //
  // The window is THREE CALENDAR WEEKS anchored on the week the selected day
  // falls in (previous / current / next). Anchoring on the week rather than
  // on the day is what makes it scrub instead of lurch: stepping day by day
  // inside the shown weeks never moves the strip under the finger, and
  // crossing a week boundary shifts it by exactly one week.
  const STRIP_DAYS = 21;
  const stripStart = $derived.by(() => {
    const d = parseDay(selectedDay);
    d.setDate(d.getDate() - d.getDay() - 7);
    return isoOf(d);
  });
  const weekStrip = $derived.by(() => {
    const raw = [];
    for (let i = 0; i < STRIP_DAYS; i++) {
      const iso = shiftISO(stripStart, i);
      raw.push({ iso, s: dayStats.get(iso) || null });
    }
    return raw.map(({ iso, s }) => {
      const d = parseDay(iso);
      return {
        iso,
        dow: d.toLocaleDateString('en-CA', { weekday: 'short' }),
        dom: d.getDate(),
        weekend: d.getDay() === 0 || d.getDay() === 6,
        count: s?.count || 0,
        gap: !!(s && !s.ready),
        aria: d.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' })
          + ', ' + (s ? `${s.count} job${s.count === 1 ? '' : 's'}, ${money(s.total)}${s.ready ? '' : ', not ready'}` : 'no jobs')
      };
    });
  });
  // Keep the selected cell centred in the strip's OWN scroller. This is the
  // one scroll this page performs on a phone now, and it moves a 76px-tall
  // horizontal rail — not the page. (The old reveal dragged the whole
  // document down to the day panel on every single tap.)
  //
  // THE FIRST CENTRING IS INSTANT AND WAITS A FRAME. On open the effect ran
  // before the strip had laid out (clientWidth 0) and asked for a SMOOTH
  // scroll that the next render interrupted, so a phone opened the Calendar
  // with the strip parked on the week BEFORE — today's cell cut off at the
  // right edge, the one cell the page is about. The first centring is now
  // 'auto' after a frame; every later pick animates.
  let stripCentred = false;
  $effect(() => {
    const iso = selectedDay;
    const el = stripEl;
    if (!el) return;
    const first = !stripCentred;
    const run = () => {
      const cell = el.querySelector(`.ws-cell[data-iso="${iso}"]`);
      if (!cell || !el.clientWidth) return;
      const left = Math.max(0, cell.offsetLeft - (el.clientWidth - cell.offsetWidth) / 2);
      try { el.scrollTo({ left, behavior: (first || reduceMotion) ? 'auto' : 'smooth' }); }
      catch (_) { el.scrollLeft = left; }
      stripCentred = true;
    };
    if (first && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(run));
    else run();
  });

  // ═══ WRITE PATH ═══════════════════════════════════════════════════════
  //
  // Every scheduling mutation is OPTIMISTIC: store.svelte.js applies the
  // change to the local arrays BEFORE the Firestore transaction runs, and it
  // does NOT undo that when the transaction fails ("remote will overwrite
  // optimistic update" — true only if a remote snapshot ever arrives).
  //
  // Offline, no snapshot arrives. The old code caught the error, fired a
  // 6-second `toast.error('Failed: …')` and left the job sitting on the new
  // day. Scroll past the toast and the board was lying: the job looked moved,
  // nothing was saved, and only a reload told the truth. On a driveway with
  // one bar that is the single most expensive failure this page can have.
  //
  // So every mutation goes through commit(), which on failure:
  //   1. re-issues the INVERSE mutation — its own optimistic half snaps
  //      store.raw AND the mirrored arrays back together, so the board tells
  //      the truth even with no network at all;
  //   2. raises a BLOCKING toast (never auto-dismisses) carrying a real Retry
  //      that re-runs the original write. The toast only closes if the retry
  //      succeeds.
  function writeReason(err) {
    const m = String(err?.message || err || '').toLowerCase();
    if (m.includes('offline') || m.includes('unavailable') || m.includes('network') || m.includes('failed to get document'))
      return 'you appear to be offline';
    if (m.includes('permission') || m.includes('insufficient')) return 'the server refused it';
    return err?.message || 'the write failed';
  }

  async function commit(label, run, revert) {
    try {
      await run();
      return true;
    } catch (err) {
      if (revert) {
        // The revert's own transaction will fail too when we're offline —
        // that's fine and expected. Its optimistic half is what we're here
        // for, and that half always lands.
        try { await revert(); } catch (_) {}
      }
      toast.blocking(`${label} didn't save — ${writeReason(err)}. The board has been put back.`, {
        key: 'cal-write-failed',
        icon: 'close',
        actionLabel: 'Retry',
        // Rejects on a second failure, which keeps the toast open instead of
        // dismissing as though it worked.
        action: async () => { await run(); toast.success(`${label} saved`); }
      });
      return false;
    }
  }

  // Delete + an 8s undo toast. A finger-slip onto the trash zone has to be
  // recoverable no matter which gesture was driving.
  async function deleteJobWithUndo(jobId) {
    const original = store.jobs.find(j => j.id === jobId);
    if (!original) return false;
    // deleteJob() also drops any $0 draft auto-invoice pointing at this job.
    // Undo used to restore the job alone, silently losing the invoice row —
    // capture them here so undo puts back everything the delete took.
    const droppedInvoices = (store.invoices || []).filter(i => i.jobId === jobId && Number(i.total) === 0);
    const c = clientById.get(original.clientId);
    const restore = () => patchData((raw) => ({
      jobs: [...(raw.jobs || []).filter(j => j.id !== jobId), original],
      invoices: [
        ...(raw.invoices || []).filter(i => !droppedInvoices.some(d => d.id === i.id)),
        ...droppedInvoices
      ]
    }));

    const ok = await commit('Delete', () => deleteJob(jobId), restore);
    if (!ok) return false;

    // toast.undo is the app's ONE undo row: an Undo button (not a tap on the
    // message body), the shared 8s window, and — if putting it back fails —
    // Toaster's own sentence built from undoVerb. The site-level catch that
    // used to concatenate a raw exception into the toast is gone with it.
    toast.undo(
      'Job deleted' + (c?.name ? ' · ' + c.name : ''),
      restore,
      { undoVerb: 'put the job back' }
    );
    return true;
  }

  // Roster drag/tap → a booked job, stamped by createJob().
  async function bookClientAt(clientId, date, time, source) {
    const client = clientById.get(clientId);
    // createJob() derives the new id as max(existing) + 1 from the same array
    // we can see here, so the id it will use is predictable — which is what
    // lets us delete the phantom if the write fails.
    const predictedId = (store.jobs || []).reduce((m, j) => Math.max(m, Number(j.id) || 0), 0) + 1;
    let newId = null;
    const ok = await commit(
      'Booking',
      async () => {
        // `dur: 2` was a frozen window-cleaning afternoon. defaultJobHours()
        // is the trade seam's own answer for the service actually booked.
        const service = client?.service || defaultService();
        newId = await createJob({
          clientId,
          clientName: client?.name || '',
          date, time, dur: defaultJobHours(service),
          cleaner: (!store.viewAs || store.viewAs === 'admin')
            ? ''
            : (store.viewAs.charAt(0).toUpperCase() + store.viewAs.slice(1)),
          service,
          total: client?.total || 0
        }, { source });
      },
      async () => {
        // Only remove a row that is unmistakably the one we just tried to
        // create — never guess at someone else's job.
        const phantom = (store.jobs || []).find(j => j.id === predictedId);
        if (phantom && phantom.clientId === clientId && phantom.date === date && phantom.time === time) {
          await deleteJob(predictedId);
        }
      }
    );
    return ok ? newId : null;
  }

  // Job drag/tap → a reschedule, stamped by updateJob(), with the same
  // double-booking warning every path used to compute separately.
  async function moveJobTo(jobId, { date, time }, spokenWhen) {
    const job = store.jobs.find(j => j.id === jobId);
    if (!job) { toast.warn('That job is no longer on the board'); return false; }
    const from = { date: job.date, time: job.time };
    const at = time || job.time || '';
    const conflict = at ? findConflict(date, at, jobId) : null;

    const ok = await commit(
      'Reschedule',
      () => rescheduleJob(jobId, time != null ? { date, time } : { date }),
      // `from.time ?? ''` — rescheduleJob skips null/undefined fields, so a
      // job that had NO time dragged onto an hour row would revert its date
      // but keep the new hour. Empty string is the store's real "no time".
      () => rescheduleJob(jobId, time != null ? { date: from.date, time: from.time ?? '' } : { date: from.date })
    );
    if (!ok) return false;

    if (conflict) toast.warn(`Rescheduled — ${conflict.clientName} is also at ${fmtTime(at) || at}`);
    else toast.success('Rescheduled to ' + spokenWhen);
    return true;
  }

  // One tap accepts a standing plan onto the day you're looking at. Nothing
  // auto-books; this is the accept.
  async function bookRecurringHere(s, targetDay = selectedDay) {
    const snapshot = (store.recurringSeries || []).find(x => x.id === s.id);
    const predictedId = (store.jobs || []).reduce((m, j) => Math.max(m, Number(j.id) || 0), 0) + 1;
    let jobId = null;
    const ok = await commit(
      'Booking',
      async () => { jobId = await bookSeriesOccurrence(s.id, targetDay); },
      // Booking advances the SERIES as well as creating the job, so the
      // rollback has to put both back or the plan silently skips a cycle.
      async () => {
        if (!snapshot) return;
        await patchData((raw) => ({
          jobs: (raw.jobs || []).filter(j => j.id !== (jobId ?? predictedId)),
          recurringSeries: (raw.recurringSeries || []).map(x => x.id === s.id ? snapshot : x)
        }));
      }
    );
    if (!ok) return;
    toast.success('Booked recurring · ' + (clientById.get(s.clientId)?.name || ''));
    if (jobId) setTimeout(() => openJob(jobId), 120);
  }

  // ═══ LIFT STATE MACHINE ═══════════════════════════════════════════════

  function beginLift(info, mode) {
    if (!isAdmin) return;
    lift = { ...info, mode };
    if (mode === 'armed') {
      dropTarget = null;
      hourDropTarget = null;
      try { navigator.vibrate?.(10); } catch (_) {}
    }
  }
  // `reason` is the rejection copy. A drop that goes nowhere has to SAY so —
  // silence reads as "the app didn't see my gesture", and the response to
  // that is to try again harder on a board that is working correctly.
  function cancelLift(reason) {
    if (!lift) return;
    lift = null;
    dropTarget = null;
    hourDropTarget = null;
    trashHot = false;
    pdGhost = null;
    pdState = null;
    if (reason) toast.info(reason);
  }
  function toggleArm(info) {
    if (!isAdmin) return;
    if (lift && lift.kind === info.kind && lift.id === info.id) { cancelLift(); return; }
    beginLift(info, 'armed');
  }

  // Place whatever is in hand onto a day (and optionally an hour). This is
  // the ONE landing function — pointer drop, armed tap, and keyboard Enter
  // all funnel here, so a drop can never behave differently depending on
  // which limb delivered it.
  async function placeLift(iso, hour = null) {
    const drag = lift;
    if (!drag) return;
    lift = null;
    dropTarget = null;
    hourDropTarget = null;
    trashHot = false;

    const time = hour != null ? String(hour).padStart(2, '0') + ':00' : null;
    const spoken = hour != null
      ? (iso === selectedDay ? hourLabel(hour) : `${relativeDay(iso) || iso} ${hourLabel(hour)}`)
      : (relativeDay(iso) || iso);

    if (drag.kind === 'job') {
      const job = store.jobs.find(j => j.id === drag.id);
      // A rejected drop has to SAY it was rejected. Silence here read as
      // "the app didn't register my gesture", and the natural response to
      // that is to try again harder.
      if (!job) { toast.warn('That job is no longer on the board'); return; }
      if (job.date === iso && (time == null || job.time === time)) {
        toast.info('Already ' + (time ? `at ${hourLabel(hour)}` : `on ${relativeDay(iso) || iso}`));
        return;
      }
      const moved = await moveJobTo(drag.id, time != null ? { date: iso, time } : { date: iso }, spoken);
      if (moved) selectDay(iso, { reveal: false });
      return;
    }

    if (drag.kind === 'client') {
      const newId = await bookClientAt(drag.id, iso, time || '09:00', time ? 'v2-cal-hour' : 'v2-cal-day');
      if (newId == null) return;
      toast.success(time ? `Booked at ${hourLabel(hour)} · opening…` : 'Job created · 9am default — opening…');
      selectDay(iso, { reveal: false });
      setTimeout(() => openJob(newId), 200);
    }
  }

  // ─── Pointer drag (mouse + pen only — see the lift note above) ─────────
  let pdState = $state(null);    // { kind, id, src?, startX, startY, dragging }
  let pdGhost = $state(null);    // { x, y, label }
  let pdSuppressClick = false;   // set true right after a drag so onclick is skipped
  let longPressTimer = null;
  let longPressInfo = null;

  function clearLongPress() {
    if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    longPressInfo = null;
  }

  const LONG_PRESS_MS = 420;
  const DRAG_SLOP = 6;

  function pointerStart(e, info) {
    if (!isAdmin) return;
    if (e.pointerType === 'touch') {
      // Touch never drags (the browser takes the gesture for scrolling and
      // fires pointercancel). A press-and-hold ARMS instead.
      clearLongPress();
      longPressInfo = { ...info, startX: e.clientX, startY: e.clientY };
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (!longPressInfo) return;
        beginLift(info, 'armed');
        pdSuppressClick = true;
        setTimeout(() => { pdSuppressClick = false; }, 400);
        longPressInfo = null;
      }, LONG_PRESS_MS);
      window.addEventListener('pointermove', pointerMove);
      window.addEventListener('pointerup', pointerUp);
      window.addEventListener('pointercancel', pointerCancel);
      return;
    }
    if (e.button !== 0) return; // left-click only
    pdState = { ...info, startX: e.clientX, startY: e.clientY, dragging: false };
    // Capture so we keep getting events even if the cursor leaves the element
    e.currentTarget.setPointerCapture?.(e.pointerId);
    window.addEventListener('pointermove', pointerMove);
    window.addEventListener('pointerup', pointerUp);
    window.addEventListener('pointercancel', pointerCancel);
  }

  // Resolve what is under a screen point, once. Both targets are cleared
  // together — the old code updated them independently, so sliding from a day
  // cell into the hour ledger left BOTH lit and the board showed two landing
  // places for one job.
  function targetAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return {
      cell:  el?.closest?.('.day') || null,
      hour:  el?.closest?.('.hour-row') || null,
      trash: el?.closest?.('.trash-zone') || null
    };
  }

  function pointerMove(e) {
    // Touch: any real movement before the hold completes means the user is
    // scrolling, not lifting. Stand down.
    if (longPressInfo) {
      if (Math.abs(e.clientX - longPressInfo.startX) > 10 || Math.abs(e.clientY - longPressInfo.startY) > 10) {
        clearLongPress();
      }
      return;
    }
    if (!pdState) return;
    const dx = e.clientX - pdState.startX;
    const dy = e.clientY - pdState.startY;
    if (!pdState.dragging && (Math.abs(dx) > DRAG_SLOP || Math.abs(dy) > DRAG_SLOP)) {
      pdState.dragging = true;
      beginLift({
        kind: pdState.kind, id: pdState.id, src: pdState.src,
        name: pdState.name, label: pdState.label
      }, 'drag');
      document.body.style.userSelect = 'none';
    }
    if (!pdState.dragging) return;
    pdGhost = { x: e.clientX, y: e.clientY, label: pdState.label };
    const t = targetAt(e.clientX, e.clientY);
    dropTarget = t.cell?.dataset?.iso || null;
    hourDropTarget = (!t.cell && t.hour && t.hour.dataset?.h != null) ? Number(t.hour.dataset.h) : null;
    trashHot = !!t.trash;
  }

  function detachPointer() {
    window.removeEventListener('pointermove', pointerMove);
    window.removeEventListener('pointerup', pointerUp);
    window.removeEventListener('pointercancel', pointerCancel);
    document.body.style.userSelect = '';
  }

  // pointercancel is an ABORT, not a drop. The old code aliased it straight to
  // pointerUp, so a gesture the browser took away (touch scroll, a system
  // edge-swipe, a pen leaving the digitizer) committed a real reschedule at
  // whatever coordinates the cancel happened to carry.
  function pointerCancel() {
    detachPointer();
    clearLongPress();
    const wasDragging = pdState?.dragging;
    pdState = null;
    pdGhost = null;
    if (wasDragging && lift?.mode === 'drag') cancelLift();
  }

  async function pointerUp(e) {
    detachPointer();
    // Touch: releasing before the hold completes is a plain tap — let the
    // element's own onclick run.
    if (longPressInfo || longPressTimer) { clearLongPress(); return; }

    const state = pdState;
    pdState = null;
    pdGhost = null;
    if (!state || !state.dragging) return; // just a click

    // It WAS a drag — suppress the click browsers fire after pointerup.
    pdSuppressClick = true;
    setTimeout(() => { pdSuppressClick = false; }, 200);

    const t = targetAt(e.clientX, e.clientY);
    const drag = lift;
    if (!drag) return;

    if (t.trash) {
      lift = null; dropTarget = null; hourDropTarget = null; trashHot = false;
      if (drag.kind !== 'job') { toast.info('Only a booked job can be dropped here'); return; }
      await deleteJobWithUndo(drag.id);
      return;
    }
    if (!t.cell && t.hour && t.hour.dataset?.h != null) {
      await placeLift(selectedDay, Number(t.hour.dataset.h));
      return;
    }
    if (t.cell?.dataset?.iso) {
      await placeLift(t.cell.dataset.iso, null);
      return;
    }
    // Released over nothing. Say so rather than silently swallowing the move.
    cancelLift(drag.kind === 'job' ? 'Dropped outside the board — nothing moved' : 'Dropped outside the board — nothing booked');
  }

  // ─── Legacy HTML5 drag (kept: some browsers still route gestures here) ──
  // A native drag takes the gesture away from the pointer machine — no more
  // pointermove, and pointerup never fires (dragend does). Stand the pointer
  // machine down here or its half-built state survives into the next gesture.
  function yieldToNativeDrag() {
    detachPointer();
    clearLongPress();
    pdState = null;
    pdGhost = null;
  }
  function onClientDragStart(e, c) {
    if (!isAdmin) { e.preventDefault?.(); return; }
    yieldToNativeDrag();
    beginLift({ kind: 'client', id: c.id, name: c.name, label: c.name || 'Client' }, 'drag');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', 'client:' + c.id);
      try { e.dataTransfer.setDragImage(e.currentTarget, 14, 14); } catch (_) {}
    }
  }
  function onJobDragStart(e, j, label) {
    if (!isAdmin) { e.preventDefault?.(); return; }
    yieldToNativeDrag();
    beginLift({ kind: 'job', id: j.id, src: j.date, label }, 'drag');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', 'job:' + j.id);
      try { e.dataTransfer.setDragImage(e.currentTarget, 14, 14); } catch (_) {}
    }
  }
  // Fires on abort (Esc, release over nothing) AND after a successful drop.
  // Clearing every target here is what stops an aborted HTML5 drag from
  // leaving a cell or an hour row lit cobalt with nothing in the air.
  function onDragEnd() {
    if (lift?.mode === 'drag') lift = null;
    dropTarget = null;
    hourDropTarget = null;
    trashHot = false;
  }
  function onCellDragOver(e, iso) {
    if (!lift) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = lift.kind === 'job' ? 'move' : 'copy';
    dropTarget = iso;
    hourDropTarget = null;
  }
  function onCellDragLeave(iso) {
    if (dropTarget === iso) dropTarget = null;
  }
  function onTrashDragOver(e) {
    if (lift?.kind !== 'job') return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    trashHot = true;
  }
  function onTrashDragLeave() { trashHot = false; }
  async function onTrashDrop(e) {
    e.preventDefault();
    trashHot = false;
    const drag = lift;
    lift = null;
    if (!drag || drag.kind !== 'job') return;
    await deleteJobWithUndo(drag.id);
  }
  function onHourDragOver(e, h) {
    if (!isAdmin || !lift) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = lift.kind === 'job' ? 'move' : 'copy';
    hourDropTarget = h;
    dropTarget = null;
  }
  function onHourDragLeave(h) {
    if (hourDropTarget === h) hourDropTarget = null;
  }
  async function onHourDrop(e, h) {
    e.preventDefault();
    hourDropTarget = null;
    await placeLift(selectedDay, h);
  }
  async function onCellDrop(e, iso) {
    e.preventDefault();
    dropTarget = null;
    await placeLift(iso, null);
  }

  // ─── Selection + reveal ───────────────────────────────────────────────
  function selectDay(iso, { reveal = true } = {}) {
    selectedDay = iso;
    focusDay = iso;
    const d = parseDay(iso);
    if (d.getMonth() !== cursor.m || d.getFullYear() !== cursor.y) {
      cursor = { y: d.getFullYear(), m: d.getMonth() };
    }
    // At 721-900 the day panel is still stacked BELOW the month, so tapping a
    // cell has to take you there or the detail is invisible. At ≤720 the day
    // panel IS the body — it is already on screen above the month, and
    // scrolling would be the pogo this recomposition exists to delete.
    if (reveal && isPhone && !compact && dayPanelEl) {
      try {
        dayPanelEl.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      } catch (_) { dayPanelEl.scrollIntoView(); }
    }
  }

  // Cell activation: while something is in hand this is the DROP, otherwise
  // it is selection. One handler, so tap and click can't diverge.
  function activateCell(iso) {
    if (armed) { placeLift(iso, null); return; }
    selectDay(iso);
  }

  // ─── Keyboard ─────────────────────────────────────────────────────────
  // Arrow keys walk the grid (paging the month when you step off it), Enter
  // opens the day, Space picks a day's first job up, Escape puts down
  // whatever is in hand.
  async function focusISO(iso) {
    focusDay = iso;
    const d = parseDay(iso);
    if (d.getMonth() !== cursor.m || d.getFullYear() !== cursor.y) {
      cursor = { y: d.getFullYear(), m: d.getMonth() };
    }
    await tick();
    document.querySelector(`.day[data-iso="${iso}"]`)?.focus();
  }

  function onCellKey(e, iso) {
    const k = e.key;
    if (k === 'ArrowLeft')  { e.preventDefault(); focusISO(shiftISO(iso, -1)); return; }
    if (k === 'ArrowRight') { e.preventDefault(); focusISO(shiftISO(iso,  1)); return; }
    if (k === 'ArrowUp')    { e.preventDefault(); focusISO(shiftISO(iso, -7)); return; }
    if (k === 'ArrowDown')  { e.preventDefault(); focusISO(shiftISO(iso,  7)); return; }
    if (k === 'Home')       { e.preventDefault(); focusISO(shiftISO(iso, -parseDay(iso).getDay())); return; }
    if (k === 'End')        { e.preventDefault(); focusISO(shiftISO(iso, 6 - parseDay(iso).getDay())); return; }
    if (k === 'PageUp')     { e.preventDefault(); focusISO(shiftISO(iso, -28)); return; }
    if (k === 'PageDown')   { e.preventDefault(); focusISO(shiftISO(iso,  28)); return; }
    if (k === 't' || k === 'T') { e.preventDefault(); focusISO(today); selectDay(today); return; }
    if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      activateCell(iso);
      return;
    }
  }

  // Escape is the universal put-it-down. Without it an armed job had no exit
  // but the Cancel button, and a pointer drag had no exit at all.
  function onWindowKey(e) {
    if (e.key === 'Escape' && lift) {
      e.preventDefault();
      cancelLift('Put back — nothing moved');
    }
  }

  // ─── Time-slot helpers (day panel) ───
  // Compute hour range based on actual jobs in day — default 7am-8pm but
  // extend if a job (or a suggested recurring visit) is outside that band.
  const dayHours = $derived.by(() => {
    let lo = 7, hi = 20;
    const consider = (t, dur) => {
      if (!t) return;
      const h = parseInt(String(t).slice(0, 2), 10);
      if (!Number.isFinite(h)) return;
      if (h < lo) lo = h;
      if (h + (Number(dur) || 2) > hi) hi = h + (Number(dur) || 2);
    };
    for (const j of selectedJobs) consider(j.time, j.dur);
    for (const g of selectedGhosts) consider(g.series.time, 2);
    lo = Math.max(0, Math.min(lo, 7));
    hi = Math.min(23, Math.max(hi, 20));
    const out = [];
    for (let h = lo; h <= hi; h++) out.push(h);
    return out;
  });

  function hourOf(t, fallback = 9) {
    if (!t) return fallback;
    const parsed = parseInt(String(t).slice(0, 2), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  const jobsByHour = $derived.by(() => {
    const m = new Map();
    for (const j of selectedJobs) {
      const h = hourOf(j.time);
      if (!m.has(h)) m.set(h, []);
      m.get(h).push(j);
    }
    return m;
  });
  const ghostsByHour = $derived.by(() => {
    const m = new Map();
    for (const g of selectedGhosts) {
      const h = hourOf(g.series.time);
      if (!m.has(h)) m.set(h, []);
      m.get(h).push(g);
    }
    return m;
  });

  function hourLabel(h) {
    if (h === 0) return '12am';
    if (h < 12) return h + 'am';
    if (h === 12) return '12pm';
    return (h - 12) + 'pm';
  }

  // ── The Now Line ──────────────────────────────────────────────────────
  // Current-time marker on today's hour grid — a single cobalt hairline +
  // dot that drifts down the schedule. The interval only runs while the
  // day panel is showing today; $effect teardown clears it.
  let nowMin = $state(new Date().getHours() * 60 + new Date().getMinutes());
  $effect(() => {
    if (!isSelectedToday) return;
    const tick2 = () => { const n = new Date(); nowMin = n.getHours() * 60 + n.getMinutes(); };
    tick2();
    const t = setInterval(tick2, 60000);
    return () => clearInterval(t);
  });
  const nowHour = $derived(Math.floor(nowMin / 60));
  const nowFrac = $derived((nowMin % 60) / 60);

  // Look for another job on the same day+time slot, excluding the dragged
  // one. Returns the conflicting job (or null) and the friendly client name.
  function findConflict(date, time, excludeId) {
    if (!date || !time) return null;
    const j = (store.jobs || []).find(x => x.date === date && x.id !== excludeId && x.time === time);
    if (!j) return null;
    const c = clientById.get(j.clientId);
    return { job: j, clientName: c?.name || 'another job' };
  }

  // ─── Screen-reader readout for a month cell ───────────────────────────
  // The whole point of the cell's dots and rails, spelled out. Without this
  // the month grid is 42 bare numbers to a screen reader.
  function dayAria(c) {
    const s = dayStats.get(c.iso);
    const parts = [parseDay(c.iso).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' })];
    if (c.isToday) parts.push('today');
    if (s) {
      parts.push(`${s.count} job${s.count === 1 ? '' : 's'}`, money(s.total));
      if (s.unassigned)  parts.push(`${s.unassigned} unassigned`);
      if (s.unconfirmed) parts.push(`${s.unconfirmed} unconfirmed`);
      if (s.ready) parts.push('ready');
    } else {
      parts.push('no jobs');
    }
    const dc = commercialByDate.get(c.iso);
    if (dc?.length) parts.push(`${dc.length} commercial`);
    const g = seriesByDate.get(c.iso);
    if (g?.length) parts.push(`${g.length} recurring plan${g.length === 1 ? '' : 's'} due`);
    const wx = weatherFor(c.iso);
    if (wx) parts.push(`${wx.label}, cleaning conditions ${wx.rating}`);
    if (armed) parts.push('press Enter to move the held job here');
    return parts.join(', ');
  }

  function jobLabel(j, c) {
    return (c?.name || j.clientName || 'Job') + (j.time ? ' · ' + (fmtTime(j.time) || j.time) : '');
  }

  // ─── Lifecycle stage (the dispatch readout) ───────────────────────────
  // Reads the stamps the field ladder writes (omwJob → omwAt, arriveAtJob →
  // arrivedAt, startJob → startedAt) — the same ladder JobRow renders, so the
  // day panel and the jobs list can never disagree about where a job is.
  // It never writes and never infers: no stamp, no claim.
  function stageOf(j) {
    if (isJobDone(j)) return null;
    if (j.startedAt) return { key: 'working', label: 'Working',    at: j.startedAt };
    if (j.arrivedAt) return { key: 'onsite',  label: 'On site',    at: j.arrivedAt };
    if (j.omwAt)     return { key: 'omw',     label: 'On the way', at: j.omwAt,
                              eta: j.omwEta && j.omwEta !== 'now' ? j.omwEta : '' };
    return null;
  }
  // Local clock reading out of an ISO stamp — "On site · 9:14am".
  function stampTime(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return fmtTime(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  }

  // ─── One-tap confirm (dispatch) ───────────────────────────────────────
  // "Unconfirmed" is one of the two gaps the whole board warns about, and
  // fixing it used to mean opening the drill. The chip on an unconfirmed row
  // flips it in place. Deterministic writes (not the toggle helper) so a
  // blocking-toast Retry can never UN-confirm a job someone confirmed in the
  // meantime; updateJob stamps lastEditedBy/At like every job mutation.
  let confirmingId = $state(null);
  async function confirmJob(id) {
    if (confirmingId != null) return;
    const live = store.jobs.find(x => x.id === id);
    if (!live || live.status === 'confirmed' || isJobDone(live)) return;
    const prevStatus = live.status || 'scheduled';
    confirmingId = id;
    try {
      const ok = await commit(
        'Confirm',
        () => updateJob(id, { status: 'confirmed' }),
        () => updateJob(id, { status: prevStatus })
      );
      if (ok) toast.success('Confirmed · ' + (clientById.get(live.clientId)?.name || live.clientName || 'job'));
    } finally {
      confirmingId = null;
    }
  }
</script>

<div class="cal" class:admin-mode={isAdmin} class:live-drag={!!lift} class:is-armed={!!armed}>

  <!-- ───────── COMMAND BAND ─────────
       The shared page opener (.command-band in app.css) — same scaffold Jobs
       and Invoices sit on: eyebrow date → route title → live sub on the left,
       the schedule pulse + month nav on the right. -->
  <header class="command-band cal-band">
    <div class="cmd-id">
      <span class="eyebrow">{heroEyebrow}</span>
      <h1 class="cmd-title">Schedule</h1>
      <p class="cmd-sub">{heroSub}</p>
    </div>

    <div class="cb-side cal-side">
      <div class="cal-stats" aria-label="Schedule pulse">
        <div class="cs"><Metric label="Today" value={String(todayStats.count)} sub={money(todayStats.total)} /></div>
        <!-- The week and month readings open their reports. WeekDrill and
             MonthDrill existed with no way in but a hand-typed ?week= link;
             these two figures are the questions they answer. Owner only —
             both roll up the whole book. -->
        {#if isAdmin}
          <button class="cs cs-open" type="button" onclick={() => openWeek(0)} aria-label="Open this week's report">
            <Metric label="This week" value={String(weekStats.count)} sub={money(weekStats.total)} />
          </button>
          <button class="cs cs-open" type="button" onclick={() => openMonth(monthOffset)} aria-label="Open the {monthShort} report">
            <Metric label="{monthShort} booked" value={money(monthStats.total)} sub="{monthStats.count} job{monthStats.count === 1 ? '' : 's'}" />
          </button>
        {:else}
          <div class="cs"><Metric label="This week" value={String(weekStats.count)} sub={money(weekStats.total)} /></div>
          <div class="cs"><Metric label="{monthShort} booked" value={money(monthStats.total)} sub="{monthStats.count} job{monthStats.count === 1 ? '' : 's'}" /></div>
        {/if}
      </div>
      <div class="month-nav">
        <button class="nav-btn" type="button" onclick={() => shift(-1)} aria-label="Previous month"><Icon name="arrow-left" size={15} /></button>
        <button class="today-btn" type="button" onclick={goToday}>Today</button>
        <button class="nav-btn" type="button" onclick={() => shift(1)} aria-label="Next month"><Icon name="arrow-right" size={15} /></button>
      </div>
    </div>
  </header>

  <!-- ───────── READINESS ─────────
       The one question the board could never answer without opening a day:
       is tomorrow actually ready to run. Jobs, money, the gaps that sink a
       morning, and the forecast — one hairline row, tap to go there. -->
  <button
    class="ready-strip"
    type="button"
    data-state={tomorrow.state}
    onclick={() => selectDay(tomorrowISO)}
    aria-label="Tomorrow's readiness — select tomorrow"
  >
    <span class="rs-key">
      <span class="rs-dot" aria-hidden="true"></span>
      <span class="rs-day">Tomorrow</span>
      <span class="rs-date">{parseDay(tomorrowISO).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
    </span>
    <span class="rs-line num">{tomorrowLine}</span>
    {#if tomorrow.gaps.length}
      <span class="rs-gaps">{tomorrow.gaps.join(' · ')}</span>
    {:else if tomorrow.state === 'ready'}
      <span class="rs-ok">Crewed and confirmed</span>
    {/if}
    {#if tomorrow.wx}
      <span class="rs-wx" data-rating={tomorrow.wx.rating}>
        <Icon name={tomorrow.wx.icon} size={12} />
        {tomorrow.wx.label}{tomorrow.wx.tmax != null ? ` ${tomorrow.wx.tmax}°` : ''} · {tomorrow.wx.why}
      </span>
    {/if}
    <span class="rs-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
  </button>

  <!-- ───────── WEEK SCRUB (≤720 only) ─────────
       The phone's day picker, sitting between the command band and the day
       ledger it drives. Three weeks, horizontally snapped, each cell a 44px+
       thumb target carrying the two readings a dispatcher scans for: how
       loaded the day is (the rail + the count) and whether it's ready (the
       amber dot). Tapping selects — or, while something is in hand, DROPS,
       exactly like a month cell or an agenda header, so reschedule works from
       the strip too. It exists only below 720px; above it the month grid is
       the page and this would be a second picker saying the same thing. -->
  {#if compact}
    <!-- NOT A TABLIST — the same incomplete widget the crew roster carried.
         `role="tablist"` + `role="tab"` promises a `tabpanel` these cells
         control and an arrow-key roving focus model; there is neither, and on
         a phone (the only width this strip exists at) the announcement
         "tab, 4 of 21" over a day picker is actively misleading. The month
         grid below is a real `role="grid"` and keeps `aria-selected`, which is
         valid there. Here it is three buttons over a ledger, and it takes the
         app's grammar for exactly that: group + aria-pressed, the same as the
         view switch fifty lines down. -->
    <div class="wkstrip" bind:this={stripEl} role="group" aria-label="Pick a day">
      {#each weekStrip as d (d.iso)}
        <button
          class="ws-cell"
          class:today={d.iso === today}
          class:selected={d.iso === selectedDay}
          class:weekend={d.weekend}
          data-iso={d.iso}
          type="button"
          aria-pressed={d.iso === selectedDay}
          aria-label={armed ? `Move the held ${lift.kind === 'job' ? 'job' : 'client'} to ${d.aria}` : d.aria}
          onclick={() => activateCell(d.iso)}
        >
          <span class="ws-dow">{d.dow}</span>
          <span class="ws-dom num">{d.dom}</span>
          <JobDots count={d.count} />
          <span class="ws-foot">
            {#if d.gap}<span class="tone-dot dot-open ws-gap" aria-hidden="true"></span>{/if}
            <span class="ws-count num">{d.count > 0 ? d.count : '—'}</span>
          </span>
        </button>
      {/each}
    </div>
  {/if}

  <!-- ───────── IN HAND ─────────
       Whatever gesture picked something up, this band is what says so. It is
       the only cancel affordance a touch user has, so on a phone it pins
       above the bottom nav where a thumb can reach it. -->
  {#if lift}
    <div class="lift-bar" role="status" aria-live="polite">
      <span class="lb-grip" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="lb-main">
        <span class="lb-label">{lift.label}</span>
        <span class="lb-hint">{liftHint}</span>
      </span>
      {#if lift.kind === 'job'}
        <button
          class="lb-trash trash-zone"
          class:hot={trashHot}
          type="button"
          onclick={() => { const id = lift.id; lift = null; deleteJobWithUndo(id); }}
          ondragover={onTrashDragOver}
          ondragleave={onTrashDragLeave}
          ondrop={onTrashDrop}
        >
          <Icon name="trash" size={13} /> Delete
        </button>
      {/if}
      <button class="lb-cancel" type="button" onclick={() => cancelLift()}>Cancel</button>
    </div>
  {/if}

  <div class="layout">

    <!-- ─────── Clients rail (admin only) ───────
         An open hairline-ruled roster, not a boxed panel. Each row is a drag
         source; the grip is the affordance, and it is also a real button so
         the roster works with a finger and with a keyboard. -->
    {#if isAdmin}
      <Panel span={12} class="cal-panel rail">
        {#snippet header()}
          <div class="sec-head">
            <span class="eyebrow">Roster</span>
            <h2 class="sec-title">Clients</h2>
          </div>
          <span class="sec-note">Drag or tap the grip</span>
        {/snippet}
        <div class="cp-search">
          <TextField bind:value={clientQ} placeholder="Search clients…">
            {#snippet icon()}<Icon name="search" size={14} />{/snippet}
          </TextField>
        </div>
        <div class="cp-list">
          {#each clientsRanked as c, i (`c-${c.id ?? i}`)}
            {@const held = lift?.kind === 'client' && lift.id === c.id}
            <div
              class="cp-item"
              class:held
              role="button"
              tabindex="0"
              draggable="true"
              ondragstart={(e) => onClientDragStart(e, c)}
              ondragend={onDragEnd}
              onpointerdown={(e) => pointerStart(e, { kind: 'client', id: c.id, name: c.name, label: c.name || 'Client' })}
              onclick={() => { if (pdSuppressClick) return; openClient(c.id); }}
              onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); openClient(c.id); } }}
              title={c.address || ''}
            >
              <span class="cp-avatar" style="background: {colorFor(c.name || '?')}">{initials(c.name)}</span>
              <span class="cp-text">
                <span class="cp-name">{c.name || 'Unnamed'}</span>
                {#if c.address}<span class="cp-addr">{c.address}</span>{/if}
              </span>
              <button
                class="cp-grip"
                type="button"
                aria-pressed={held}
                aria-label={held ? `Put ${c.name || 'client'} down` : `Pick ${c.name || 'client'} up to book a day`}
                onclick={(e) => { e.stopPropagation(); if (pdSuppressClick) return; toggleArm({ kind: 'client', id: c.id, name: c.name, label: c.name || 'Client' }); }}
                onpointerdown={(e) => e.stopPropagation()}
              ><i></i><i></i><i></i></button>
            </div>
          {/each}
          {#if clientsRanked.length === 0}
            <p class="cp-empty">No matches</p>
          {/if}
        </div>
      </Panel>
    {/if}

    <!-- ─────── Month grid ───────
         A precise instrument: hairline cells on the canvas, quiet tabular day
         numbers, today marked by a cobalt rail (never a filled box), the load
         read as crew tone dots over a printed count, readiness as one amber dot,
         the forecast as one small glyph. Out-of-month days recede by ink
         weight alone. On a phone this panel can flip to an agenda, because a
         42-cell grid at 375px can show a number and two dots and nothing
         more. -->
    <Panel span={12} class={'cal-panel month' + (compact && !monthOpen ? ' collapsed' : '')}>
      {#snippet header()}
        <div class="sec-head">
          <!-- Collapsed on a phone, this header is the section's whole
               presence, so it names the month rather than whichever inner
               view happens to be selected behind it. -->
          <span class="eyebrow">{compact && !monthOpen ? 'Browse' : isPhone && mobileView === 'agenda' ? 'Agenda' : 'Month'}</span>
          <h2 class="sec-title">{compact && !monthOpen ? monthLabel : isPhone && mobileView === 'agenda' ? 'Next 45 days' : monthLabel}</h2>
        </div>
        <div class="mh-side">
          {#if compact}
            <!-- The demotion. Below 720 the month is no longer the page — the
                 day ledger is — so this section is collapsed by default and
                 opens on demand, for the one job a month grid is actually good
                 at on a phone: spotting which week is heavy. -->
            <button
              class="month-toggle"
              class:open={monthOpen}
              type="button"
              aria-expanded={monthOpen}
              onclick={() => monthOpen = !monthOpen}
            >
              {monthOpen ? 'Hide' : 'Browse'}
              <Icon name="chevron-down" size={13} />
            </button>
          {/if}
          {#if isPhone && (!compact || monthOpen)}
            <!-- lib/SegmentedTabs.svelte: the app's one segmented control,
                 with the roving tabindex and the 44px touch floor built in.
                 The hand-rolled pair this replaces sat at 34px — and this
                 control only exists on a phone. -->
            <SegmentedTabs
              bind:value={mobileView}
              tabs={[{ key: 'agenda', label: 'Agenda' }, { key: 'month', label: 'Month' }]}
              label="Calendar view"
              onchange={setMobileView}
            />
          {/if}
          {#if isAdmin && (!compact || monthOpen || !!lift)}
            <span class="sec-note" class:live={!!lift}>
              {lift ? liftHint : 'Drag a client onto a day'}
            </span>
          {/if}
        </div>
      {/snippet}

      {#if compact && !monthOpen}
        <!-- Collapsed: nothing renders. The 42-cell grid and the 45-day list
             are both real work to paint, and neither is the thing a phone
             opened this page for. -->
      {:else if isPhone && mobileView === 'agenda'}
        <!-- ─── Agenda (phone) ─── -->
        <div class="agenda">
          {#each agenda as d (d.iso)}
            {@const ready = d.stats ? d.stats.ready : true}
            <section class="ag-day" class:today={d.iso === today} class:selected={d.iso === selectedDay}>
              <!-- While something is in hand the day header IS the landing
                   target — otherwise reschedule would only work in the month
                   view, which is the view a phone shouldn't have to be in. -->
              <button
                class="ag-head"
                type="button"
                onclick={() => activateCell(d.iso)}
                aria-label={armed ? `Move the held ${lift.kind === 'job' ? 'job' : 'client'} to ${d.label}` : `Open ${d.label}`}
              >
                <span class="ag-when">
                  <span class="ag-label">{d.label}</span>
                  <span class="ag-sub">{armed ? 'Put it here' : d.sub}</span>
                </span>
                <span class="ag-marks">
                  {#if d.stats && !ready}<span class="tone-dot dot-open" title="Not ready"></span>{/if}
                  {#if d.wx}<span class="ag-wx" data-rating={d.wx.rating}><Icon name={d.wx.icon} size={12} /></span>{/if}
                  {#if d.stats}<span class="ag-total num">{money(d.stats.total)}</span>{/if}
                </span>
              </button>

              {#if !d.jobs.length && !d.comm.length && !d.ghosts.length}
                <p class="ag-empty">Nothing booked</p>
              {/if}

              {#if d.stats && !ready}
                <p class="ag-gap">
                  {#if d.stats.unassigned}{d.stats.unassigned} unassigned{/if}{#if d.stats.unassigned && d.stats.unconfirmed}{' · '}{/if}{#if d.stats.unconfirmed}{d.stats.unconfirmed} unconfirmed{/if}
                </p>
              {/if}

              {#each d.comm as cj, i (`agc-${cj.id ?? i}`)}
                <button class="ag-row commercial" type="button" onclick={() => openCommercial(cj.id)}>
                  <span class="ag-time">All day</span>
                  <span class="ag-main">
                    <span class="ag-name">{cj.projectName || cj.contactCompany || cj.clientName || 'Commercial'}</span>
                    <span class="ag-meta">Commercial</span>
                  </span>
                  {#if cj.totalValue}<span class="ag-amt num">{money(cj.totalValue)}</span>{/if}
                </button>
              {/each}

              {#each d.jobs as j (`ag-${j.id}`)}
                {@const c = clientById.get(j.clientId)}
                {@const st = stageOf(j)}
                {@const held = lift?.kind === 'job' && lift.id === j.id}
                <div class="ag-row job" class:held
                     class:is-open={drills.jobId === j.id}
                     class:is-seen={drills.jobId === null && lastOpened.jobId === j.id}
                     data-status={isJobDone(j) ? 'done' : j.status === 'confirmed' ? 'conf' : 'sched'}>
                  <button class="ag-open" type="button" aria-current={drills.jobId === j.id ? 'true' : undefined} onclick={() => openJob(j.id)}>
                    <span class="ag-time num">{fmtTime(j.time) || '—'}</span>
                    <span class="ag-main">
                      <span class="ag-name">{c?.name || j.clientName || 'Unknown'}</span>
                      <span class="ag-meta">
                        {#if j.cleaner}
                          <span class="tone-dot" style="background: {colorFor(displayCleaner(j.cleaner))}"></span>{displayCleaner(j.cleaner)}
                        {:else}
                          <span class="tone-dot dot-open"></span>Unassigned
                        {/if}
                        {#if st}{' · '}<span class="ag-stage" data-stage={st.key}>{st.label}</span>{/if}
                        {#if j.service}{' · '}{j.service}{/if}
                      </span>
                    </span>
                    <span class="ag-amt num">{money(j.total)}</span>
                  </button>
                  {#if isAdmin}
                    <button
                      class="ag-lift"
                      type="button"
                      aria-pressed={held}
                      aria-label={held ? 'Put this job down' : `Move ${c?.name || 'this job'}`}
                      onclick={() => toggleArm({ kind: 'job', id: j.id, src: j.date, label: jobLabel(j, c) })}
                    ><i></i><i></i><i></i></button>
                  {/if}
                </div>
              {/each}

              {#each d.ghosts as s (`agg-${s.id}`)}
                {@const cl = clientById.get(s.clientId)}
                <div class="ag-row ghost">
                  <span class="ag-time num">{fmtTime(s.time) || '9am'}</span>
                  <span class="ag-main">
                    <span class="ag-name">{cl?.name || 'Client'}</span>
                    <span class="ag-meta">Recurring due · {freqLabel(s.frequency)}</span>
                  </span>
                  <button class="rec-book" type="button" onclick={() => bookRecurringHere(s, d.iso)}>
                    <Icon name="calendar" size={12} /> Book
                  </button>
                </div>
              {/each}
            </section>
          {/each}
          {#if agenda.length === 0}
            <EmptyState
              kind="filtered"
              icon="calendar"
              title="Nothing on the next 45 days"
              hint="The agenda lists every booked day ahead. Put something on the board and it appears here."
              actionLabel="Book a job"
              onaction={() => window.dispatchEvent(new CustomEvent('quickadd:job'))}
            />
          {/if}
        </div>
      {:else}
        <div class="month-grid" use:monthSwipe>
          <div class="dow-row" aria-hidden="true">
            {#each ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'] as d}
              <span class="dow">{d}</span>
            {/each}
          </div>
          <!-- CRITICAL: the `.wk` wrappers are `display: contents` — they give
               the grid valid ARIA rows without introducing a box that would
               break the 7-column tiling (or, worse, a 1px gutter the drop
               resolver would read as a dead zone). -->
          <div class="grid" role="grid" aria-label="{monthLabel} — arrow keys move, Enter opens the day">
            {#each weeks as wk, wi (wi)}
              <div class="wk" role="row">
                {#each wk as c (c.iso)}
                  {@const stats = dayStats.get(c.iso)}
                  {@const dc = commercialByDate.get(c.iso) || []}
                  {@const ghosts = seriesByDate.get(c.iso) || []}
                  {@const wx = weatherFor(c.iso)}
                  <div
                    class="day"
                    data-iso={c.iso}
                    class:out-month={!c.inMonth}
                    class:today={c.isToday}
                    class:weekend={c.isWeekend}
                    class:selected={selectedDay === c.iso}
                    class:has-jobs={!!stats || dc.length > 0}
                    class:drop-target={dropTarget === c.iso}
                    ondragover={(e) => onCellDragOver(e, c.iso)}
                    ondragleave={() => onCellDragLeave(c.iso)}
                    ondrop={(e) => onCellDrop(e, c.iso)}
                    onclick={() => { if (pdSuppressClick) return; activateCell(c.iso); }}
                    role="gridcell"
                    aria-selected={selectedDay === c.iso}
                    aria-label={dayAria(c)}
                    tabindex={focusDay === c.iso ? 0 : -1}
                    onfocus={() => { focusDay = c.iso; }}
                    onkeydown={(e) => onCellKey(e, c.iso)}
                  >
                    <span class="day-head">
                      <span class="day-num">{c.dom}</span>
                      <span class="day-marks">
                        {#if stats?.unassigned}
                          <span class="tone-dot dot-open" title="{stats.unassigned} job{stats.unassigned === 1 ? '' : 's'} with nobody assigned"></span>
                        {:else if stats?.unconfirmed}
                          <span class="tone-dot dot-unconfirmed" title="{stats.unconfirmed} job{stats.unconfirmed === 1 ? '' : 's'} not confirmed"></span>
                        {/if}
                        {#each (stats?.cleaners || []).slice(0, 3) as cl (cl)}
                          <span class="tone-dot crew-dot" style="background: {colorFor(cl)}" title={cl}></span>
                        {/each}
                        {#if (stats?.cleaners?.length || 0) > 3}
                          <span class="crew-more num" title="{stats.cleaners.length} crew">+{stats.cleaners.length - 3}</span>
                        {/if}
                        {#if dc.length > 0}
                          <span class="cm-dot" title="{dc.length} commercial"></span>
                        {/if}
                        {#if ghosts.length > 0}
                          <span class="ghost-dot" title="{ghosts.length} recurring plan{ghosts.length === 1 ? '' : 's'} due"></span>
                        {/if}
                      </span>
                    </span>

                    {#if stats || wx}
                      <span class="day-foot">
                        {#if stats}
                          <span class="day-total" title="{stats.count} job{stats.count === 1 ? '' : 's'} · {money(stats.total)}">
                            <!-- Count AND value: "how heavy" and "how much"
                                 are different questions and a cell must
                                 answer both without being opened. -->
                            <span class="dt-count">{stats.count}</span>
                            <span class="dt-sep" aria-hidden="true">·</span>
                            <span class="dt-fig">{'$' + compactNum(stats.total)}</span>
                            {#if stats.cashTotal > 0}<span class="day-cash-dot" title="{money(stats.cashTotal)} collected in cash on {stats.cashCount} job{stats.cashCount === 1 ? '' : 's'}"></span>{/if}
                          </span>
                          <!-- The phone's swap for the money figure: at 50px a
                               count is the reading that changes what you do. -->
                          <span class="day-count num" title="{stats.count} job{stats.count === 1 ? '' : 's'}">{stats.count}</span>
                        {/if}
                        {#if wx}
                          <span class="day-wx" data-rating={wx.rating} title="{wx.label} · {wx.why}{wx.tmax != null ? ` · ${wx.tmax}°` : ''}">
                            <Icon name={wx.icon} size={11} />
                          </span>
                        {/if}
                      </span>
                    {/if}
                  </div>
                {/each}
              </div>
            {/each}
          </div>
        </div>
      {/if}
    </Panel>

    <!-- ─────── Day panel ───────
         Open section: the day's headline numbers over a hairline-ruled hour
         ledger, with the forecast verdict and the readiness line stated
         before you have to read a single row. -->
    <Panel span={12} class="cal-panel day-panel">
      {#snippet header()}
        <div class="sec-head" bind:this={dayPanelEl}>
          <span class="eyebrow">{isSelectedToday ? 'Today' : selectedDay === tomorrowISO ? 'Tomorrow' : 'Day'}</span>
          <h2 class="sec-title dp-title">{selectedLabel}</h2>
        </div>
        {#if isAdmin && lift?.kind === 'job' && lift.mode === 'drag'}
          <div
            class="trash-zone"
            class:hot={trashHot}
            ondragover={onTrashDragOver}
            ondragleave={onTrashDragLeave}
            ondrop={onTrashDrop}
            role="region"
            aria-label="Drop here to delete"
          >
            <Icon name="trash" size={13} /> Drop to delete
          </div>
        {:else}
          <button class="dp-sheet-btn" type="button" onclick={() => daySheetOpen = true}
            title="The crew's morning brief for this day — route, weather, access notes, flags">
            Day sheet
          </button>
        {/if}
      {/snippet}

      <div class="dp-summary">
        <div class="sum"><Metric label="Jobs" value={String(selectedJobs.length)} /></div>
        <div class="sum"><Metric label="Revenue" value={money(selectedTotal)} /></div>
        <div class="sum"><Metric label="Confirmed" value={String(selectedConfirmed)} /></div>
        <!-- "Everything on this day is done" used to be a green NUMBER. Tone
             is a dot on the label, never the figure. -->
        <div class="sum">
          <Metric
            label="Done"
            value={String(selectedDone)}
            tone={selectedJobs.length > 0 && selectedDone === selectedJobs.length ? 'positive' : 'neutral'}
          />
        </div>
      </div>

      <!-- Verdict line: readiness + forecast, stated once. -->
      {#if selectedJobs.length > 0 || selectedWx}
        <div class="dp-verdict">
          {#if selectedJobs.length > 0}
            <span class="dv-ready" data-state={selectedStats?.ready ? 'ready' : 'gap'}>
              <span class="dv-dot" aria-hidden="true"></span>
              {#if selectedStats?.ready}
                Ready — everyone assigned and confirmed
              {:else}
                {[
                  selectedStats?.unassigned ? `${selectedStats.unassigned} unassigned` : '',
                  selectedStats?.unconfirmed ? `${selectedStats.unconfirmed} unconfirmed` : ''
                ].filter(Boolean).join(' · ')}
              {/if}
            </span>
          {/if}
          {#if selectedWx}
            <span class="dv-wx" data-rating={selectedWx.rating}>
              <Icon name={selectedWx.icon} size={12} />
              {selectedWx.label}{selectedWx.tmax != null ? ` ${selectedWx.tmax}°` : ''} · {selectedWx.why}
            </span>
          {:else if weather.status === 'error'}
            <span class="dv-wx" data-rating="none">Forecast unavailable</span>
          {/if}
        </div>
      {/if}

      <div class="dp-body">
        {#if selectedJobs.length === 0 && selectedCommercial.length === 0 && selectedGhosts.length === 0}
          <!-- This was a THIRD hand-rolled empty variant, and the only one in
               the app with a bordered icon tile — the exact thing Invoices'
               own empty-state comment says must not exist. It renders through
               the shared component now.
               A day with nothing on it is a consequence of which day is
               selected, so it takes the filtered weight. A brand-new
               workspace is a different event: the roster is empty too, so
               "drag a client onto a day" describes a drag with nothing to
               drag, and the honest primary is the client, not the job. -->
          {#if dayOne && isAdmin}
            <EmptyState
              kind="day-one"
              icon="calendar"
              title="Nothing booked yet"
              hint="Add somebody first — then drag them from the roster onto a day, or tap a grip and pick an hour."
              steps={[
                'Add a client.',
                'Drop them on a day.',
                'Drag it again any time the day moves.'
              ]}
              actionLabel="Add your first client"
              onaction={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}
              footnote="Move anything later by dragging it. Nothing is locked in."
            />
          {:else if isAdmin}
            <!-- The hint used to name ONE move, and it was a drag from a
                 roster that on a phone sits below the fold and has never
                 worked by touch. The button books here, on this day, at the
                 app's 9am default — the same event and the same detail shape
                 the Dashboard's day-empty fires. -->
            <EmptyState
              kind="filtered"
              icon="clock"
              title="Nothing scheduled"
              hint="Book one here, or pick a client from the roster below and tap its grip."
              actionLabel={bookHereLabel}
              onaction={() => window.dispatchEvent(new CustomEvent('quickadd:job', { detail: { date: selectedDay, time: '09:00' } }))}
            />
          {:else}
            <EmptyState
              kind="waiting"
              icon="clock"
              title="Nothing scheduled"
              hint="Jobs booked for you show up on the day."
            />
          {/if}
        {/if}

        {#if selectedCommercial.length > 0}
          <p class="block-label">Commercial</p>
          <div class="cm-list">
            {#each selectedCommercial as cj, i (`cm-${cj.id ?? i}`)}
              <div
                class="cm-row"
                role="button"
                tabindex="0"
                onclick={() => openCommercial(cj.id)}
                onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCommercial(cj.id); } }}
              >
                <span class="cm-main">
                  <span class="cm-name">{cj.projectName || cj.contactCompany || cj.clientName || 'Commercial'}</span>
                  <span class="cm-sub">
                    {#if cj.siteAddress}<span class="cm-addr"><Icon name="map-pin" size={11} /> {cj.siteAddress}</span>{/if}
                    {#if cj.scheduleEnd && cj.scheduleEnd !== cj.scheduleStart}
                      <span class="cm-span">{spanLabel(cj.scheduleStart, cj.scheduleEnd)}</span>
                    {:else}
                      <span class="cm-span">One day</span>
                    {/if}
                  </span>
                </span>
                {#if cj.totalValue}<span class="cm-val">{money(cj.totalValue)}</span>{/if}
              </div>
            {/each}
          </div>
        {/if}

        {#if selectedGhosts.length > 0}
          <p class="block-label">
            {selectedGhosts.length} recurring plan{selectedGhosts.length === 1 ? '' : 's'} to book
            <span class="bl-note">— suggested, nothing books itself</span>
          </p>
        {/if}

        <!-- Time-slot ledger: hour rows · drag or tap to place · the row
             itself is the drop target. Suggested recurring visits sit in it
             as dashed ghosts at the hour their plan asks for. -->
        {#if selectedCommercial.length > 0}<p class="block-label">Residential</p>{/if}
        <div class="hourgrid" class:has-drag={!!lift} role="grid" aria-label="Hour ledger for {selectedLabel}">
          {#each dayHours as h (h)}
            {@const jobs = jobsByHour.get(h) || []}
            {@const ghosts = ghostsByHour.get(h) || []}
            <div
              class="hour-row"
              data-h={h}
              class:drop-target={hourDropTarget === h}
              class:filled={jobs.length > 0}
              class:has-ghost={ghosts.length > 0}
              class:is-now={isSelectedToday && h === nowHour}
              class:concurrent={jobs.length > 1}
              ondragover={(e) => onHourDragOver(e, h)}
              ondragleave={() => onHourDragLeave(h)}
              ondrop={(e) => onHourDrop(e, h)}
              role="row"
              tabindex="-1"
            >
              {#if isSelectedToday && h === nowHour}
                <!-- The Now Line — current time, fractionally placed in this hour's row -->
                <div class="now-line" style="top: {Math.round(nowFrac * 100)}%" aria-hidden="true"><span class="now-dot"></span></div>
              {/if}
              <span class="hour-label" role="rowheader">
                {hourLabel(h)}
                {#if jobs.length > 1}<span class="hour-stack-tag">{jobs.length}<Icon name="crew" size={9} /></span>{/if}
              </span>
              <div class="hour-slots" role="gridcell">
                {#if armed}
                  <!-- A finger needs a target it can SEE. While something is
                       armed every hour offers an explicit quiet landing track;
                       drag users keep the whole row as before. -->
                  <button class="hour-drop" type="button" onclick={() => placeLift(selectedDay, h)}>
                    Put {lift.kind === 'job' ? 'it' : 'them'} at {hourLabel(h)}
                  </button>
                {/if}
                {#each jobs as j (`${j.id ?? 'j'}`)}
                  {@const c = clientById.get(j.clientId)}
                  {@const isDone = isJobDone(j)}
                  {@const isConf = j.status === 'confirmed'}
                  {@const isPaid = isJobPaid(j)}
                  {@const stage = stageOf(j)}
                  {@const held = lift?.kind === 'job' && lift.id === j.id}
                  {@const commProj = j.id && String(j.id).startsWith('_comm_')
                    ? (store.commercialJobs || []).find(p => String(j.id).startsWith('_comm_' + p.id + '_'))
                    : null}
                  <div
                    class="slot-job"
                    class:on-hour={!j.time || fmtTime(j.time) === hourLabel(h)}
                    class:held
                    class:is-open={drills.jobId === j.id}
                    class:is-seen={drills.jobId === null && lastOpened.jobId === j.id}
                    aria-current={drills.jobId === j.id ? 'true' : undefined}
                    data-status={isDone ? 'done' : isConf ? 'conf' : 'sched'}
                    role="button"
                    tabindex="0"
                    draggable={isAdmin ? 'true' : 'false'}
                    ondragstart={(e) => onJobDragStart(e, j, jobLabel(j, c))}
                    ondragend={onDragEnd}
                    onpointerdown={(e) => pointerStart(e, { kind: 'job', id: j.id, src: j.date, label: jobLabel(j, c) })}
                    onclick={(e) => { e.stopPropagation(); if (pdSuppressClick) return; openJob(j.id); }}
                    onkeydown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); openJob(j.id); }
                      else if (e.key === ' ' && isAdmin) { e.preventDefault(); toggleArm({ kind: 'job', id: j.id, src: j.date, label: jobLabel(j, c) }); }
                    }}
                  >
                    <span class="sj-time">{fmtTime(j.time) || hourLabel(h)}</span>
                    <span class="sj-main">
                      <span class="sj-name">{c?.name || j.clientName || commProj?.projectName || commProj?.clientName || commProj?.contactCompany || 'Unknown'}</span>
                      <span class="sj-line">
                        {#if j.service || c?.service}<span class="sj-meta">{j.service || c?.service}</span>{/if}
                        {#if j.cleaner}
                          <span class="sj-cleaner"><span class="tone-dot" style="background: {colorFor(displayCleaner(j.cleaner))}"></span>{displayCleaner(j.cleaner)}</span>
                        {:else}
                          <span class="sj-open" title="No crew assigned — nobody is going to this job">
                            <span class="tone-dot dot-open"></span>Unassigned
                          </span>
                        {/if}
                        {#if stage}
                          <!-- Where the job actually is right now, off the
                               field ladder's stamps. Dot carries the tone. -->
                          <span class="sj-stage" data-stage={stage.key} title="{stage.label}{stage.eta ? ` · ETA ${stage.eta}` : ''} since {stampTime(stage.at)}">
                            <span class="tone-dot"></span>{stage.label}{stampTime(stage.at) ? ` ${stampTime(stage.at)}` : ''}
                          </span>
                        {/if}
                        {#if isJobCash(j)}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{:else if isPaid}<span class="sj-paid">Paid</span>{/if}
                      </span>
                      {#if isAdmin && !isDone && !isConf}
                        <!-- The one-tap remedy for the amber the month view
                             showed. Lives on the row it fixes. -->
                        <button
                          class="sj-confirm"
                          type="button"
                          disabled={confirmingId === j.id}
                          aria-label={`Mark ${c?.name || j.clientName || 'this job'} confirmed`}
                          onclick={(e) => { e.stopPropagation(); if (pdSuppressClick) return; confirmJob(j.id); }}
                          onpointerdown={(e) => e.stopPropagation()}
                        >{confirmingId === j.id ? 'Confirming…' : 'Confirm'}</button>
                      {/if}
                    </span>
                    <span class="sj-amount">
                      {#if isJobCash(j)}<span class="sj-cash-dot" title="Paid in cash · {j.cashCollector ? displayCleaner(j.cashCollector) + ' collected' : 'collector unset'}"></span>{/if}
                      {money(j.total)}
                    </span>
                    {#if isAdmin}
                      <button
                        class="sj-lift"
                        type="button"
                        aria-pressed={held}
                        aria-label={held ? 'Put this job down' : `Move ${c?.name || 'this job'} — then pick a day or an hour`}
                        onclick={(e) => { e.stopPropagation(); if (pdSuppressClick) return; toggleArm({ kind: 'job', id: j.id, src: j.date, label: jobLabel(j, c) }); }}
                        onpointerdown={(e) => e.stopPropagation()}
                      ><i></i><i></i><i></i></button>
                    {/if}
                  </div>
                {/each}

                {#each ghosts as g (`g-${g.series.id}`)}
                  {@const s = g.series}
                  {@const cl = clientById.get(s.clientId)}
                  <div class="slot-ghost" class:overdue={g.overdue}>
                    <span class="sg-time">{fmtTime(s.time) || hourLabel(h)}</span>
                    <span class="sg-main">
                      <span class="sg-name">{cl?.name || 'Client'}</span>
                      <span class="sg-line">
                        <span class="sg-meta">{s.service} · {freqLabel(s.frequency)} · {money(s.total)}</span>
                        {#if g.overdue}<span class="sg-flag">due {s.nextDate}</span>{/if}
                      </span>
                    </span>
                    <button class="rec-book" type="button" onclick={(e) => { e.stopPropagation(); bookRecurringHere(s); }}>
                      <Icon name="calendar" size={12} /> Book
                    </button>
                  </div>
                {/each}
              </div>
            </div>
          {/each}
        </div>
        <!-- Phone only (see the ≤720 block): with the empty hours folded away
             the ledger stops advertising that an hour IS a target, so a light
             day says it once in words. -->
        {#if isAdmin && selectedJobs.length > 0 && selectedJobs.length < 3}
          <p class="hour-hint">Tap a job's grip to move it, then pick an hour.</p>
        {/if}
      </div>
    </Panel>
  </div>

  {#if pdGhost}
    <div class="drag-ghost" style="left: {pdGhost.x + 12}px; top: {pdGhost.y + 12}px;">
      <span class="dg-grip" aria-hidden="true"><i></i><i></i><i></i></span>
      <span>{pdGhost.label}</span>
    </div>
  {/if}
</div>

<DaySheet date={selectedDay} bind:open={daySheetOpen} />
{#if isAdmin}<ChaseQueue bind:open={chaseOpen} />{/if}

<style>
  /* ───────── CARBON Calendar — the scheduling instrument ─────────
     Three open sections on one true-neutral canvas: the roster you drag FROM,
     the month grid you drag ONTO, the day ledger you drop INTO. No boxed
     panels — sections are ruled by hairlines and the month is DRAWN in
     hairlines (cell borders that tile edge to edge). The only cards on the
     page are the things that genuinely float: a job block and its ghost.

     Drag affordance is the page's core interaction, so it is loud in
     GEOMETRY, not in light: while something is in hand the grid's own rules
     turn cobalt, the hovered cell takes a cobalt wash + inset cobalt hairline,
     and the hour ledger's rules go cobalt too. No glows, no gradients.

     CRITICAL: `.day`, `.hour-row` and `.trash-zone` are load-bearing class
     names — the pointer drag state machine locates drop targets with
     document.elementFromPoint(...).closest(). Never rename them, and never
     put a `pointer-events: none` layer over them. */
  .cal {
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
    padding: var(--s-4) var(--s-5);
    height: 100%;
    min-height: 0;
    overflow: hidden;
  }

  /* ─────── Command band (the shared page opener) ─────── */
  .cal-band { flex-shrink: 0; padding: var(--s-2) var(--s-2) var(--s-4); gap: var(--s-6); }
  .cmd-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  /* "Wednesday, September 30" must never split mid-date. */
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
  }
  .cal-side { gap: var(--s-6); align-items: flex-end; }

  /* Schedule pulse — three quiet readings on one hairline-divided rail. */
  .cal-stats { display: flex; align-items: stretch; min-width: 0; }
  /* A real basis, not "auto": the Metric inside is an inline-size container,
     which has NO intrinsic width in a flex row, so "auto" measured each
     reading at its padding alone — three figures crushed to 20px with their
     labels gone (seen at 1366). The floor fits "Sep booked / $4,810". */
  .cs {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 var(--s-5);
    flex: 0 0 auto;
    min-width: 132px;
  }
  .cs + .cs { border-left: 1px solid var(--panel-line); }
  /* A reading that opens its report: no chrome of its own, a press fill,
     and the pointer. */
  .cs-open {
    appearance: none;
    background: transparent;
    border-top: none;
    border-right: none;
    border-bottom: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    border-radius: 0;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) { .cs-open:hover { background: var(--fill-hover); } }
  .cs-open:active { background: var(--fill-hover); }
  .cs-open:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .cs:first-child { padding-left: 0; }
  .cs:last-child { padding-right: 0; }
  /* The label / figure / caption type is lib/Metric.svelte's, on the ramp
     and in the app's one metric rhythm. This rail hand-rolled it at 12px and
     11.5px, which is where two of this file's raw sizes lived. What stays
     here is the RAIL: three equal readings split by hairlines. */

  /* Month nav — calm neutral controls, one cobalt "Today". */
  .month-nav { display: flex; gap: var(--s-2); align-items: center; flex-shrink: 0; }
  .nav-btn,
  .today-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font: inherit;
    cursor: pointer;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line);
    color: var(--ink-1);
    border-radius: var(--r-md);
    transition: background var(--d-norm) var(--ease-out),
                border-color var(--d-norm) var(--ease-out),
                color var(--d-norm) var(--ease-out);
  }
  .nav-btn { width: 36px; height: 36px; }
  .today-btn {
    height: 36px;
    padding: 0 15px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--cwc-cobalt-2);
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }
  /* Linear ladder: hover snaps in, eases out. */
  @media (hover: hover) {
    .nav-btn:hover {
      background: rgba(255,255,255,0.07);
      border-color: var(--line-2);
      color: var(--ink-0);
      transition-duration: 0ms;
    }
    .today-btn:hover {
      background: rgba(59,130,246,0.20);
      border-color: var(--accent);
      transition-duration: 0ms;
    }
  }

  /* ─────── Readiness strip ───────
     One hairline row on the canvas. State is carried by a single 5px dot —
     amber when tomorrow has gaps, green when it's clean, ink when it's
     empty. No banner, no fill. */
  .ready-strip {
    appearance: none;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--s-4);
    width: 100%;
    padding: 9px var(--s-2);
    background: none;
    border: none;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition: background var(--d-norm) var(--ease-out);
  }
  @media (hover: hover) {
    .ready-strip:hover { background: rgba(255,255,255,0.03); transition-duration: 0ms; }
  }
  .rs-key { display: inline-flex; align-items: baseline; gap: var(--s-2); flex-shrink: 0; }
  .rs-dot {
    width: 5px; height: 5px; border-radius: 50%;
    background: var(--line-3);
    align-self: center;
    flex-shrink: 0;
  }
  .ready-strip[data-state="gap"]   .rs-dot { background: var(--amber); }
  .ready-strip[data-state="ready"] .rs-dot { background: var(--green); }
  .rs-day { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; }
  .rs-date { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; }
  .rs-line { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); white-space: nowrap; flex-shrink: 0; }
  .rs-gaps { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .rs-ok { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .rs-wx {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs); font-weight: 500; color: var(--ink-3);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
    margin-left: auto;
  }
  /* The forecast in ink with a dot for a fair or poor day: red words and a
     red rain icon said "exception" three ways on one line. */
  .rs-wx[data-rating="fair"]::before,
  .rs-wx[data-rating="poor"]::before { content: ''; width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .rs-wx[data-rating="fair"]::before { background: var(--amber); }
  .rs-wx[data-rating="poor"]::before { background: var(--red); }
  .rs-go { color: var(--ink-4); display: inline-flex; flex-shrink: 0; }

  /* ─────── In-hand band ───────
     The only cancel a touch user has. Hairline row on desktop; on a phone it
     pins above the bottom nav so the thumb can always put the job down. */
  .lift-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding: 8px var(--s-3);
    border: 1px solid var(--accent-edge);
    background: var(--accent-fill);
    border-radius: var(--r-md);
    min-width: 0;
  }
  .lb-grip { display: flex; flex-direction: column; gap: 2.5px; width: 11px; flex-shrink: 0; }
  .lb-grip i { display: block; height: 1.5px; border-radius: 1px; background: var(--cwc-cobalt-2); }
  .lb-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .lb-label { font-size: var(--t-xs); font-weight: 600; color: var(--ink-0); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lb-hint { font-size: var(--t-xs); font-weight: 500; color: var(--cwc-cobalt-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lb-cancel,
  .lb-trash {
    appearance: none;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 0 12px;
    min-height: 32px;
    border-radius: var(--r-md);
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
    display: inline-flex; align-items: center; gap: 6px;
  }
  .lb-cancel {
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--line-2);
    transition: background var(--d-norm) var(--ease-out);
  }
  @media (hover: hover) {
    .lb-cancel:hover { background: rgba(255,255,255,0.06); transition-duration: 0ms; }
  }

  /* ─────── Cockpit layout: roster | month | day ───────
     grid-template-rows: minmax(0, 1fr) is the critical bit — without it the
     rows default to content height, the day ledger balloons past the
     viewport, and `.dp-body`'s overflow-y never engages. */
  .layout {
    display: grid;
    grid-template-columns: 292px minmax(0, 1fr) 400px;
    grid-template-rows: minmax(0, 1fr);
    gap: var(--s-4);
    align-items: stretch;
    flex: 1;
    min-height: 0;
  }
  .cal:not(.admin-mode) .layout { grid-template-columns: minmax(0, 1fr) 400px; }

  /* Each column is an open <Panel> section. Override the component's default
     `span 12` so the three sit in their tracks, and let each flex to fill so
     the inner lists scroll instead of overflowing. */
  .layout :global(.cal-panel) {
    grid-column: auto !important;
    min-height: 0;
    overflow: hidden;
    gap: var(--s-3);
  }
  /* The Panel body is the flexing scroll host — let it take the slack. */
  .layout :global(.cal-panel > .panel-body) {
    flex: 1;
    min-height: 0;
  }
  /* Vertical hairline between the columns — the sections are separated by a
     rule, not by card walls. */
  .cal.admin-mode .layout :global(.cal-panel.month),
  .cal.admin-mode .layout :global(.cal-panel.day-panel),
  .cal:not(.admin-mode) .layout :global(.cal-panel.day-panel) {
    border-left: 1px solid var(--line);
    padding-left: var(--s-4);
  }

  /* ─────── Section headers (open sections) ─────── */
  .sec-head { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .sec-title {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    line-height: 1.1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dp-title { font-size: var(--t-md); }
  .mh-side { display: flex; flex-direction: column; align-items: flex-end; gap: 7px; min-width: 0; }
  .sec-note {
    align-self: flex-end;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-4);
    white-space: nowrap;
    flex-shrink: 0;
    transition: color var(--d-norm) var(--ease-out);
  }
  /* The one moment the note earns cobalt: something is in the air. */
  .sec-note.live { color: var(--cwc-cobalt-2); font-weight: 600; }

  /* Month | Agenda is lib/SegmentedTabs.svelte now — see the note in the
     markup. The local pair it replaced was 34px tall on a control that only
     ever renders on a phone. */

  /* Month disclosure (≤720 only — the element doesn't exist above it). Quiet
     ghost, same shape vocabulary as the day-sheet button; the chevron is the
     only thing that moves. */
  .month-toggle {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    padding: 0 12px;
    min-height: 44px;
    cursor: pointer;
    flex-shrink: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  /* Gated like every other hover on this page: the disclosure only exists
     below 720px, where :hover latches on the last thing tapped and left the
     toggle looking permanently pressed. */
  @media (hover: hover) {
    .month-toggle:hover { background: var(--fill-hover); border-color: var(--line-3); }
  }
  .month-toggle :global(svg) { transition: transform var(--d-norm) var(--ease-out); }
  .month-toggle.open :global(svg) { transform: rotate(180deg); }

  /* ─────── The week scrub (≤720 only) ───────
     Dashboard's WeekStrip vocabulary — dow / number / dot ledger / count —
     cut down to a 46px cell and set on a snapped horizontal scroller. The
     load is one dot per job (lib/JobDots.svelte), the same mark every day
     surface uses; the alpha-ramped bar that used to sit here was a chart of
     the count the cell's own foot prints. Three weeks fit in ~1,020px of
     scroll; the selected cell is kept centred by the effect in the script. */
  .wkstrip {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: 46px;
    gap: 4px;
    flex-shrink: 0;
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
    scroll-snap-type: x proximity;
    scrollbar-width: none;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--line);
    mask-image: linear-gradient(90deg, transparent 0, black 10px, black calc(100% - 20px), transparent);
    -webkit-mask-image: linear-gradient(90deg, transparent 0, black 10px, black calc(100% - 20px), transparent);
  }
  .wkstrip::-webkit-scrollbar { display: none; }
  .ws-cell {
    appearance: none;
    background: transparent;
    color: inherit;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    padding: 5px 4px 4px;
    min-height: 76px;
    display: flex;
    flex-direction: column;
    align-items: center;
    /* Centred in the 76px track. The height was sized around a 20px density
       bar; with the bar replaced by a 4px dot row the four glyph runs would
       otherwise sit at the top of the cell over ~18px of dead floor. */
    justify-content: center;
    gap: 2px;
    cursor: pointer;
    scroll-snap-align: center;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .ws-cell.today { background: var(--accent-fill); border-color: var(--accent-edge); }
  .ws-cell.selected { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent); }
  .ws-cell:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .ws-dow { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); line-height: 1.1; }
  .ws-cell.weekend .ws-dow { color: var(--ink-4); }
  .ws-cell.today .ws-dow,
  .ws-cell.selected .ws-dow { color: var(--cwc-cobalt-2); }
  .ws-dom {
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.15;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
  }
  /* The scrub carries the same dot ledger as every other day surface
     (lib/JobDots.svelte). The height-filled bar it replaced was a third
     drawing of a count the cell's own foot already prints. */
  .ws-foot { display: inline-flex; align-items: center; gap: 3px; line-height: 1; }
  .ws-gap { width: 5px; height: 5px; }
  .ws-count {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .ws-cell.today .ws-count,
  .ws-cell.selected .ws-count { color: var(--ink-1); }

  /* Day sheet — quiet ghost action in the day header. */
  .dp-sheet-btn {
    padding: 5px 12px;
    min-height: 32px;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
    transition: background var(--d-norm) var(--ease-out), color var(--d-norm) var(--ease-out);
  }
  @media (hover: hover) {
    .dp-sheet-btn:hover { background: rgba(255,255,255,0.05); color: var(--ink-0); transition-duration: 0ms; }
  }

  /* ─────── Clients roster — hairline-ruled rows, no chips ─────── */
  .cp-search { flex-shrink: 0; }
  .cp-list {
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-y: contain;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    margin: 0 calc(-1 * var(--s-2));
  }
  .cp-item {
    appearance: none;
    background: none;
    border: none;
    border-top: 1px solid var(--line);
    color: inherit;
    text-align: left;
    cursor: grab;
    padding: 8px var(--s-2);
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) auto;
    gap: var(--s-2);
    align-items: center;
    min-width: 0;
    font: inherit;
    transition: background var(--d-norm) var(--ease-out);
  }
  .cp-item:first-child { border-top: none; }
  @media (hover: hover) {
    .cp-item:hover { background: rgba(255,255,255,0.04); transition-duration: 0ms; }
    .cp-item:hover .cp-grip i { background: var(--ink-2); }
  }
  .cp-item:active { cursor: grabbing; background: rgba(255,255,255,0.06); }
  /* In hand — a cobalt leading rail, the same language the day panel uses. */
  .cp-item.held { box-shadow: inset 2px 0 0 var(--accent); background: var(--accent-fill); }
  .cp-avatar {
    width: 28px; height: 28px;
    border-radius: var(--r-sm);
    color: #fff;
    font-weight: 600;
    font-size: var(--t-xs);
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .cp-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .cp-name { font-weight: 600; font-size: var(--t-xs); color: var(--ink-0); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cp-addr { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  /* Grip — three hairline bars, and a REAL button. It's the drag affordance
     for a mouse and the pick-up affordance for a finger or a keyboard. */
  .cp-grip,
  .sj-lift,
  .ag-lift {
    appearance: none;
    background: none;
    border: none;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 3px;
    width: 30px;
    padding: 0 9px;
    min-height: 30px;
    flex-shrink: 0;
    border-radius: var(--r-sm);
    transition: background var(--d-norm) var(--ease-out);
  }
  .cp-grip i,
  .sj-lift i,
  .ag-lift i {
    display: block; height: 1.5px; border-radius: 1px;
    background: var(--line-3);
    transition: background var(--d-norm) var(--ease-out);
  }
  @media (hover: hover) {
    .cp-grip:hover, .sj-lift:hover, .ag-lift:hover { background: rgba(255,255,255,0.06); transition-duration: 0ms; }
    .cp-grip:hover i, .sj-lift:hover i, .ag-lift:hover i { background: var(--ink-1); }
  }
  .cp-grip[aria-pressed="true"] i,
  .sj-lift[aria-pressed="true"] i,
  .ag-lift[aria-pressed="true"] i { background: var(--cwc-cobalt-2); }
  .cp-empty { text-align: center; padding: var(--s-5) 0; color: var(--ink-3); font-size: var(--t-xs); }

  /* ─────── Month grid — the instrument ─────── */
  .month-grid {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  .dow-row {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    border-bottom: 1px solid var(--line);
    padding-bottom: 7px;
    flex-shrink: 0;
  }
  .dow {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--ink-3);
    text-align: left;
    padding-left: var(--s-2);
  }
  /* The grid is DRAWN in hairlines — but the cells TILE with zero gaps.
     CRITICAL: no `gap` here. The drag state machine resolves drop targets with
     document.elementFromPoint(...).closest('.day'); a 1px gutter between cells
     is a dead zone where a release would silently no-op. So the rules are
     cell borders (right + bottom, trimmed at the outer edge), never gaps.
     The `.wk` row wrappers are `display: contents` for the same reason —
     valid ARIA rows that add no box and no gutter. */
  .grid {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    grid-template-rows: repeat(6, 1fr);
    flex: 1;
    min-height: 0;
  }
  .wk { display: contents; }
  /* Something in hand → the board's own rules go cobalt. This is the drop
     affordance: structure, not light. */
  .cal.live-drag .day { cursor: copy; border-color: rgba(59,130,246,0.30); }

  .day {
    position: relative;
    background: transparent;
    border-right: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    padding: 7px var(--s-2) 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    min-width: 0;
    cursor: pointer;
    transition: background var(--d-norm) var(--ease-out), border-color var(--d-norm) var(--ease-out);
  }
  /* Trim the outer edge: last column keeps no right rule, last row no bottom. */
  .day:nth-child(7) { border-right: none; }
  .wk:last-child .day { border-bottom: none; }
  @media (hover: hover) {
    .day:hover { background: rgba(255,255,255,0.04); transition-duration: 0ms; }
  }
  /* Out-of-month days recede by ink weight alone — no dark box. */
  .day.out-month .day-num { color: var(--ink-4); }
  .day.out-month .day-foot,
  .day.out-month .day-marks { opacity: 0.42; }
  .day.weekend:not(.out-month) { background: rgba(255,255,255,0.014); }

  /* TODAY — a cobalt rail down the leading edge. Never a filled box. */
  .day.today { box-shadow: inset 2px 0 0 var(--accent); }
  .day.today .day-num { color: var(--cwc-cobalt-2); }
  /* SELECTED — the same cobalt, different geometry: a full inset hairline. */
  .day.selected { background: rgba(255,255,255,0.05); box-shadow: inset 0 0 0 1px var(--accent-edge); }
  .day.today.selected { box-shadow: inset 2px 0 0 var(--accent), inset 0 0 0 1px var(--accent-edge); }
  /* THE FOCUS DAY — the keyboard's position in the grid. A 2px cobalt inset
     ring, louder than selection on purpose: it is the thing that moves. */
  .day:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--cwc-cobalt-2);
    background: rgba(255,255,255,0.05);
  }
  .day.today:focus-visible { box-shadow: inset 0 0 0 2px var(--cwc-cobalt-2); }
  /* DROP TARGET — cobalt wash + a 2px inset rule, and the day number goes
     cobalt too. Wins over everything: while something is in the air there
     must be exactly one unmistakable answer to "where will this land". */
  .day.drop-target {
    background: rgba(59,130,246,0.16) !important;
    box-shadow: inset 0 0 0 2px var(--accent) !important;
  }
  .day.drop-target .day-num { color: var(--cwc-cobalt-2); }

  .day-head { display: flex; align-items: center; justify-content: space-between; gap: 5px; min-width: 0; }
  .day-num {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    letter-spacing: -0.01em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  /* Crew presence, readiness, commercial, recurring — compact tone dots and
     nothing louder. Order is deliberate: the WARNING dot leads. */
  .day-marks { display: inline-flex; align-items: center; gap: 3px; flex-shrink: 0; }
  .tone-dot { width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; }
  /* Amber = work on the board with nobody assigned to it. */
  .tone-dot.dot-open { background: var(--amber); }
  /* Hollow ring = booked but the customer never confirmed. Quieter than
     unassigned, because someone is at least going. */
  .tone-dot.dot-unconfirmed { background: none; box-shadow: inset 0 0 0 1.5px var(--amber); }
  .crew-more { font-size: var(--t-xs); font-weight: 600; color: var(--ink-4); line-height: 1; }
  .cm-dot { width: 5px; height: 5px; border-radius: 1.5px; background: var(--accent); flex-shrink: 0; }
  /* Recurring due — a hollow cobalt ring. Suggested, not booked. */
  .ghost-dot {
    width: 5px; height: 5px; border-radius: 50%;
    box-shadow: inset 0 0 0 1.5px var(--accent);
    flex-shrink: 0;
  }

  /* The foot pins to the cell floor. It used to float above the density
     rail, which carried the `margin-top: auto` and the 6px of floor clearance
     for both of them; with the rail deleted the foot inherits the job. */
  .day-foot {
    display: flex; align-items: center; justify-content: space-between;
    gap: 5px; min-width: 0;
    margin-top: auto;
    padding-bottom: 7px;
  }
  /* Ink-first money; the brass dot beside it is the only cash signal. */
  .day-total {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    line-height: 1;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    letter-spacing: -0.01em;
  }
  .dt-fig { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  /* The count leads and reads a step quieter than the money — same figure
     family, different ink weight, so "3 · $1.2k" scans as one phrase. */
  .dt-count { color: var(--ink-3); flex-shrink: 0; }
  .dt-sep { color: var(--ink-4); flex-shrink: 0; }
  .day.today .day-total { color: var(--ink-1); }
  .day-cash-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--cwc-gold); flex-shrink: 0; }
  /* Job count — the phone's replacement for the money figure. */
  .day-count { display: none; font-size: var(--t-xs); font-weight: 600; color: var(--ink-2); line-height: 1; }
  /* Forecast — one 11px glyph, tinted only when it's a problem. Rain and
     wind are why a booked day doesn't happen. */
  /* The glyph stays ink; a fair or poor day adds the dot. A red cloud and an
     amber cloud were colour doing a dot's job at 11px. */
  .day-wx { display: inline-flex; align-items: center; gap: 3px; color: var(--ink-4); flex-shrink: 0; line-height: 0; }
  .day-wx[data-rating="fair"]::after, .day-wx[data-rating="poor"]::after { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; flex: none; width: 5px; height: 5px; }
  .day-wx[data-rating="fair"]::after { background: var(--amber); }
  .day-wx[data-rating="poor"]::after { background: var(--red); }

  /* The density rail is gone: "3 · $1.2k" in the cell's foot is the same
     fact stated as a number, and CARBON draws no bars. */

  /* ─────── Agenda (phone) ─────── */
  .agenda { display: flex; flex-direction: column; }
  .ag-day { display: flex; flex-direction: column; padding-bottom: var(--s-3); border-top: 1px solid var(--line); }
  .ag-day:first-child { border-top: none; }
  .ag-day.today { box-shadow: inset 2px 0 0 var(--accent); }
  .ag-day.selected { background: rgba(255,255,255,0.03); }
  .ag-head {
    appearance: none;
    display: flex; align-items: center; justify-content: space-between;
    gap: var(--s-3);
    width: 100%;
    min-height: 44px;
    padding: var(--s-3) var(--s-2) 6px;
    background: none; border: none; color: inherit; font: inherit;
    text-align: left; cursor: pointer; min-width: 0;
  }
  .ag-when { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ag-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; }
  .ag-sub { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; }
  .ag-marks { display: inline-flex; align-items: center; gap: var(--s-2); flex-shrink: 0; }
  /* Armed → every day header announces itself as a landing place, in the same
     dashed-cobalt language the hour ledger uses. */
  .cal.is-armed .ag-head {
    box-shadow: inset 0 0 0 1px var(--accent-edge);
    border-radius: var(--r-md);
  }
  .cal.is-armed .ag-sub { color: var(--cwc-cobalt-2); font-weight: 600; }
  .ag-wx { display: inline-flex; align-items: center; gap: 4px; color: var(--ink-3); line-height: 0; }
  .ag-wx[data-rating="fair"]::after, .ag-wx[data-rating="poor"]::after { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .ag-wx[data-rating="fair"]::after { background: var(--amber); }
  .ag-wx[data-rating="poor"]::after { background: var(--red); }
  .ag-total { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); white-space: nowrap; }
  /* While something is in hand this line reads "Put it here" and IS the
     landing target for the day, so it carries the touch floor. */
  .ag-empty {
    display: flex;
    align-items: center;
    min-height: 44px;
    margin: 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    padding: 0 var(--s-2) 6px;
  }
  .ag-gap { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); padding: 0 var(--s-2) 6px; }
  .ag-gap::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--amber); margin-right: 6px; vertical-align: 1px; }

  /* A row is a hairline with a status rail — the same grammar as the day
     ledger's job block, minus the card. The card is for things you pick up;
     in the agenda the grip does that job on its own. */
  .ag-row {
    display: flex;
    align-items: stretch;
    gap: 2px;
    min-width: 0;
    border-top: 1px solid var(--line);
    border-left: 2px solid var(--line-3);
    margin-right: var(--s-2);
  }
  /* STATUS IS A DOT BY THE TIME, NOT A COLOURED RAIL. Every agenda row
     carried a 2px rail — green done, cobalt confirmed, grey booked — which is
     the rail G3 names ("including one that calls itself structure"). The
     rail is one neutral hairline for every row now; the state is a 6px dot
     in front of the time. */
  .ag-row.job[data-status="done"] .ag-time::before,
  .ag-row.job[data-status="conf"] .ag-time::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; flex: none; margin-right: 6px; vertical-align: 1px; }
  .ag-row.job[data-status="done"] .ag-time::before { background: var(--green); }
  .ag-row.job[data-status="conf"] .ag-time::before { background: var(--accent); }
  /* ─── SEEN — where you were, on a phone ───────────────────────────────
     The agenda is 45 days deep and a drill is a full-screen sheet here, so
     coming back from one used to mean re-finding a name by scrolling. This is
     Jobs.svelte's landmark verbatim (`.job.is-seen`): a 2px cobalt rail INSET
     on the leading edge, drawn just inside the row's own status rail, which
     stays semantic. Inset so nothing is laid out or shifted to make room for
     it — a row that jumps when it lights is worse than no mark.
     Never paints beside .is-open — that class only applies with no drill up. */
  .ag-row.job.is-seen { box-shadow: inset 2px 0 0 var(--accent-edge); }
  /* OPEN — the sheet is up over this row. (`.held` follows so a job in hand
     still outranks it: being carried is the louder fact.) */
  .ag-row.job.is-open { background: var(--accent-fill); }
  .ag-row.held { background: var(--accent-fill); }
  /* Commercial rows and ghosts are single controls, not [open | grip] pairs,
     so they carry the 3-track layout themselves. */
  .ag-row.commercial,
  .ag-open {
    appearance: none;
    flex: 1;
    display: grid;
    grid-template-columns: 54px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-2);
    min-height: 52px;
    padding: 8px var(--s-2) 8px var(--s-3);
    background: none; border: none; color: inherit; font: inherit;
    text-align: left; cursor: pointer; min-width: 0;
  }
  /* Commercial work names itself in the meta line; no accent edge. */
  .ag-row.commercial {
    border-top: 1px solid var(--line);
  }
  .ag-row.ghost {
    border-left-color: var(--accent);
    border-top-style: dashed;
    display: grid;
    grid-template-columns: 54px minmax(0, 1fr) auto;
    align-items: center;
    padding: 8px var(--s-2) 8px var(--s-3);
    gap: var(--s-2);
  }
  .ag-time { font-size: var(--t-label); font-weight: 600; color: var(--ink-2); white-space: nowrap; }
  .ag-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .ag-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ag-meta {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs); color: var(--ink-3);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
  }
  .ag-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; }
  .ag-lift { align-self: center; min-width: 44px; min-height: 44px; }
  /* Stage in the agenda meta — cobalt text (green once working), no chip. */
  /* Stage in the agenda meta — ink words in weight. It was cobalt text,
     green once working: two colours for one word. */
  .ag-stage { color: var(--ink-1); font-weight: 600; }

  /* ─────── Day panel ─────── */
  /* Trash zone — a red hairline outline, no glow. Only exists while a job is
     in hand. */
  .trash-zone {
    padding: 7px var(--s-3);
    min-height: 32px;
    border: 1px dashed rgba(221,122,110,0.40);
    background: rgba(221,122,110,0.06);
    color: var(--negative);
    text-align: center;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0;
    border-radius: var(--r-md);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    white-space: nowrap;
    cursor: pointer;
    font-family: inherit;
  }
  .trash-zone.hot {
    background: rgba(221,122,110,0.18);
    border-style: solid;
    border-color: var(--negative);
  }

  /* Four calm headline numbers on one hairline-divided rail. */
  .dp-summary {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border-bottom: 1px solid var(--line);
    padding-bottom: var(--s-3);
    flex-shrink: 0;
  }
  .sum { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .sum + .sum { border-left: 1px solid var(--line); padding-left: var(--s-3); }
  /* Same swap as the pulse rail above: lib/Metric.svelte owns label, figure
     and caption; this block owns only the four-track rail they sit on. */

  /* The verdict line — readiness and forecast, before any row is read. */
  .dp-verdict {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
    flex-shrink: 0;
    font-size: var(--t-xs);
    min-width: 0;
  }
  .dv-ready { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: var(--ink-2); min-width: 0; }
  .dv-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--green); flex-shrink: 0; }
  .dv-ready[data-state="gap"] { color: var(--ink-1); }
  .dv-ready[data-state="gap"] .dv-dot { background: var(--amber); }
  .dv-wx {
    display: inline-flex; align-items: center; gap: 5px;
    font-weight: 500; color: var(--ink-3);
    margin-left: auto; min-width: 0;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .dv-wx[data-rating="fair"]::before,
  .dv-wx[data-rating="poor"]::before { content: ''; width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .dv-wx[data-rating="fair"]::before { background: var(--amber); }
  .dv-wx[data-rating="poor"]::before { background: var(--red); }

  .dp-body {
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-y: contain;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    margin: 0 calc(-1 * var(--s-2));
    padding: 0 var(--s-2);
  }
  .block-label {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0;
    margin: var(--s-3) 0 var(--s-1);
  }
  .block-label:first-child { margin-top: 0; }
  .bl-note { font-weight: 500; color: var(--ink-4); }

  .rec-book {
    appearance: none; flex: none;
    display: inline-flex; align-items: center; gap: 5px;
    color: var(--cwc-cobalt-2); background: var(--accent-fill);
    border: 1px solid var(--accent-edge); padding: 6px 12px; border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-norm) var(--ease-out), border-color var(--d-norm) var(--ease-out);
  }
  @media (hover: hover) {
    .rec-book:hover { background: rgba(59,130,246,0.20); border-color: var(--accent); transition-duration: 0ms; }
  }

  /* `.empty` / `.empty-icon` deleted — the day panel renders
     `lib/EmptyState.svelte`. The 40px bordered icon tile went with it: it was
     the app's only third empty-state variant and the component's mark is the
     one vocabulary for this. */

  /* Commercial — hairline rows with a cobalt leading rail. */
  .cm-list { display: flex; flex-direction: column; }
  .cm-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-3);
    padding: 10px var(--s-2) 10px var(--s-3);
    border-top: 1px solid var(--line);
    cursor: pointer;
    min-width: 0;
    transition: background var(--d-norm) var(--ease-out);
  }
  .cm-row:first-child { border-top: none; }
  @media (hover: hover) {
    .cm-row:hover { background: rgba(255,255,255,0.035); transition-duration: 0ms; }
  }
  .cm-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .cm-name { font-weight: 600; font-size: var(--t-sm); color: var(--ink-0); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cm-sub { display: flex; align-items: center; gap: var(--s-2); min-width: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .cm-addr { display: inline-flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cm-span { white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums; }
  .cm-val {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }

  /* Floating drag ghost — the one element that genuinely floats, so it is the
     one element allowed a shadow. Flat fill, hairline, no glow. */
  .drag-ghost {
    position: fixed;
    /* The ghost follows the finger over everything, which is the toast rung —
     * 9999 was a number outside the app's stacking vocabulary entirely. */
    z-index: var(--z-toast);
    pointer-events: none;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 7px 12px;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    color: var(--ink-0);
    font-size: var(--t-label);
    font-weight: 600;
    border-radius: var(--r-md);
    box-shadow: 0 10px 30px -14px rgba(0,0,0,0.80);
    white-space: nowrap;
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    user-select: none;
  }
  .dg-grip { display: flex; flex-direction: column; gap: 2.5px; width: 10px; flex-shrink: 0; }
  .dg-grip i { display: block; height: 1.5px; border-radius: 1px; background: var(--ink-3); }

  /* ─────── Hour ledger (day panel) ─────── */
  /* CRITICAL: no overflow:hidden here. The hourgrid used to clip itself when
     flexbox squeezed it (small laptops where the day column's height was less
     than 14 rows × ~50px). `.dp-body` then thought its content fit and never
     engaged its own overflow-y — so the evening slots vanished with no way to
     reach them. Letting hourgrid grow to its natural height lets `.dp-body`
     see the overflow and scroll like it should. */
  .hourgrid {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    overflow: visible; /* see CRITICAL note above — never clip */
  }
  .hour-row {
    position: relative; /* anchors the Now Line */
    display: grid;
    grid-template-columns: 60px minmax(0, 1fr);
    gap: 8px;
    padding: 7px 0;
    min-height: 44px;
    border-top: 1px solid var(--line);
    transition: background var(--d-norm) var(--ease-out), border-color var(--d-norm) var(--ease-out);
    align-items: start;
  }
  /* Something in hand → the ledger's rules go cobalt, same language as the
     month. */
  .hourgrid.has-drag .hour-row { cursor: copy; border-top-color: rgba(59,130,246,0.30); }
  .hour-row.drop-target {
    background: rgba(59,130,246,0.12);
    box-shadow: inset 2px 0 0 var(--accent), inset 0 0 0 1px var(--accent-edge);
  }
  .hour-row.drop-target .hour-label { color: var(--cwc-cobalt-2); }
  /* Two or more jobs in one hour — a whisper of cobalt, the count is on the label. */
  .hour-row.concurrent { background: rgba(59,130,246,0.035); }
  @media (hover: hover) {
    .hour-row:hover { background: rgba(255,255,255,0.02); transition-duration: 0ms; }
  }

  /* Phone-only footnote under the folded ledger — see the ≤720 block. */
  .hour-hint {
    display: none;
    margin: var(--s-3) 0 0;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
  }

  /* The armed landing track. Fourteen of these are on screen at once, so it
     is a QUIET dashed track at rest — ink-3 on nothing — and only earns
     cobalt under the cursor. A row of fourteen cobalt bars would read as an
     alarm, not an invitation. */
  .hour-drop {
    appearance: none;
    width: 100%;
    min-height: 34px;
    padding: 7px 12px;
    font: inherit; font-size: var(--t-xs); font-weight: 500;
    color: var(--ink-3);
    background: none;
    border: 1px dashed var(--line-2);
    border-radius: var(--r-md);
    cursor: pointer;
    text-align: left;
    transition: background var(--d-norm) var(--ease-out),
                border-color var(--d-norm) var(--ease-out),
                color var(--d-norm) var(--ease-out);
  }
  .hour-drop:focus-visible {
    outline: none;
    color: var(--cwc-cobalt-2);
    border-color: var(--accent);
    background: var(--accent-fill);
  }
  @media (hover: hover) {
    .hour-drop:hover {
      color: var(--cwc-cobalt-2);
      border-color: var(--accent);
      background: var(--accent-fill);
      transition-duration: 0ms;
    }
  }

  /* The Now Line — 1px cobalt hairline + dot marking the current time. */
  .now-line {
    position: absolute;
    left: 0;
    right: 0;
    height: 1px;
    background: var(--accent);
    pointer-events: none;
    z-index: 2;
  }
  .now-dot {
    position: absolute;
    left: 0;
    top: -2px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
  }

  .hour-label {
    padding: 8px 6px 0 0;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0;
    align-self: start;
    display: flex;
    flex-direction: column;
    gap: 6px;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .hour-stack-tag {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    background: var(--accent-fill);
    border: 1px solid var(--accent-edge);
    padding: 2px 6px;
    border-radius: var(--r-sm);
    width: fit-content;
    letter-spacing: 0;
  }
  .hour-slots {
    padding: 0 0 0 2px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    min-height: 30px;
    min-width: 0;
  }

  /* ─────── Job block — the page's one true card ───────
     It floats (you pick it up and move it), so it earns a surface:
       [time]  [name + service/crew/pay line]  [amount]  [grip]
     The middle column owns `minmax(0, 1fr)` + `min-width: 0` so truncation is
     intentional ellipsis on the meta line, never a squished name. */
  .slot-job {
    appearance: none;
    background: var(--panel-fill);
    border: 1px solid var(--line);
    border-left: 2px solid var(--line-3);
    border-radius: var(--r-md);
    color: inherit;
    cursor: pointer;
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto auto;
    column-gap: 10px;
    align-items: center;
    padding: 10px 12px;
    text-align: left;
    min-width: 0;
    min-height: 56px;
    position: relative;
    transition: background var(--d-norm) var(--ease-out), border-color var(--d-norm) var(--ease-out);
    user-select: none;
    -webkit-user-drag: element;
  }
  /* All inner spans pass pointer events through so the whole card is the hit
     area — without this the Icon SVG / inline pills swallow the parent click.
     (The drag state machine also relies on elementFromPoint landing on a
     drop target, not on a child of the block.) The grip is the one exception:
     it is a real control and must stay hittable. */
  .slot-job > * { pointer-events: none; }
  .slot-job > .sj-lift { pointer-events: auto; }
  @media (hover: hover) {
    .slot-job:hover {
      background: var(--panel-2-fill);
      border-color: var(--line-2);
      transition-duration: 0ms;
    }
  }
  .slot-job:active { background: var(--bg-3); }
  .slot-job[draggable="true"] { cursor: grab; }
  .slot-job[draggable="true"]:active { cursor: grabbing; }

  /* ─── HELD vs OPEN vs SEEN — three facts, three marks ───────────────────
     This page had exactly one of the three. `.held` (a job picked up and
     looking for a place to land) was marked; the job whose DRILL is up, and
     the job whose drill you just closed, were not — so tapping a stop in the
     hour ledger, reading it, and closing the sheet put you back on an
     undifferentiated column of blocks. Every other list in the cockpit has
     answered this since `lastOpened` landed (Jobs.svelte:.job.is-seen,
     Clients.svelte:.roster-row.is-seen); the scheduling board hadn't.
     The vocabulary is the app's, adapted to the one object here that already
     spends its LEFT edge on something semantic (the status rail):
       open — accent fill, border untouched, rail untouched
       seen — accent EDGE only: a landmark, not a state
       held — fill AND edge, declared last, because being carried is the
              loudest thing that can be true of a block.
     Nothing is laid out or moved by any of the three. */
  .slot-job.is-open { background: var(--accent-fill); }
  @media (hover: hover) {
    /* Hover on an open block deepens the fill one step and leaves the mark
       intact — same rung Jobs and Clients use for a held row. */
    .slot-job.is-open:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  }
  .slot-job.is-seen { border-color: var(--accent-edge); }
  /* In hand — cobalt fill + edge, so the held job is unmistakable while you
     go looking for where to put it. */
  .slot-job.held { background: var(--accent-fill); border-color: var(--accent-edge); }
  .slot-job:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  /* Status rail — done = green (complete), confirmed = cobalt (locked in),
     scheduled = neutral hairline. Only the meaningful states catch the eye. */
  /* Same move as the agenda: the rail is neutral for every block, and the
     state is a dot in front of the time. */
  .slot-job[data-status="done"],
  .slot-job[data-status="conf"],
  .slot-job[data-status="sched"] { border-left-color: var(--line-3); }

  /* Time — a plain tabular figure, not a chip. Tone comes from the rail. */
  .sj-time {
    font-size: var(--t-label);
    color: var(--ink-2);
    font-weight: 600;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    text-align: left;
    white-space: nowrap;
  }
  .slot-job[data-status="done"] .sj-time::before,
  .slot-job[data-status="conf"] .sj-time::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; flex: none; margin-right: 6px; vertical-align: 1px; }
  .slot-job[data-status="done"] .sj-time::before { background: var(--green); }
  .slot-job[data-status="conf"] .sj-time::before { background: var(--accent); }

  .sj-main {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .sj-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sj-line {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.2;
  }
  .sj-meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    flex: 1 1 auto;
  }
  /* Crew reads as a tone dot + name, matching the month grid's dot language. */
  .sj-cleaner {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-2);
    white-space: nowrap;
    flex-shrink: 0;
  }
  /* Unassigned reads in the same slot as the crew name — same geometry, the
     dot carries the warning. Nothing louder; it is a gap, not an error. */
  .sj-open {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .sj-paid {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    letter-spacing: 0;
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* Lifecycle stage — the dispatch readout. Ink text, the dot carries the
     tone: hollow cobalt = en route, solid cobalt = on site, green = working.
     Same dot grammar as the month grid. */
  .sj-stage {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .sj-stage .tone-dot { background: var(--accent); }
  .sj-stage[data-stage="omw"] .tone-dot { background: none; box-shadow: inset 0 0 0 1.5px var(--accent); }
  .sj-stage[data-stage="working"] .tone-dot { background: var(--green); }

  /* One-tap confirm — a quiet cobalt chip on the row it fixes. Same accent
     vocabulary as the recurring Book action. */
  .sj-confirm {
    appearance: none;
    align-self: flex-start;
    margin-top: 3px;
    display: inline-flex;
    align-items: center;
    min-height: 26px;
    padding: 3px 11px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    background: var(--accent-fill);
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-md);
    cursor: pointer;
    pointer-events: auto;
    white-space: nowrap;
    transition: background var(--d-norm) var(--ease-out), border-color var(--d-norm) var(--ease-out);
  }
  @media (hover: hover) {
    .sj-confirm:hover:not(:disabled) { background: rgba(59,130,246,0.20); border-color: var(--accent); transition-duration: 0ms; }
  }
  .sj-confirm:disabled { opacity: 0.55; cursor: default; }
  .sj-confirm:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  /* Amount — ink-first, tabular, reserved width so it never wraps. */
  .sj-amount {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    letter-spacing: -0.01em;
    white-space: nowrap;
    text-align: right;
  }
  /* Brass dot = cash collected on this job. */
  .sj-cash-dot {
    display: inline-block;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--cwc-gold);
    margin-right: 5px;
    vertical-align: 1px;
  }

  /* ─────── Suggested recurring visit — a GHOST ───────
     Dashed edge, ink-3 text, one cobalt Book. It reads as "this could be
     here", never as "this is here". Nothing on this page books itself. */
  .slot-ghost {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto;
    column-gap: 10px;
    align-items: center;
    padding: 9px 12px;
    min-height: 52px;
    border: 1px dashed var(--accent-edge);
    border-radius: var(--r-md);
    background: rgba(59,130,246,0.045);
    min-width: 0;
  }
  .sg-time {
    font-size: var(--t-label); font-weight: 600; color: var(--ink-2);
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .sg-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .sg-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sg-line { display: flex; align-items: center; gap: 7px; min-width: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .sg-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .sg-flag { color: var(--ink-1); font-weight: 600; white-space: nowrap; flex-shrink: 0; display: inline-flex; align-items: center; gap: 5px; }
  .sg-flag::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--amber); }

  /* ─────── Responsive ───────
     >1280 : full 3-column cockpit (roster | month | day).
     ≤1280 : drop the roster to a full-width shelf, month | day below.
     ≤1100 : single column + natural page scroll — the hour ledger is too tall
             for a viewport-locked layout once it is the only column, and the
             scroll-in-scroll pattern used to cut off the evening slots.
     ≤900  : phone-shaped stack, 44px targets, horizontal roster shelf, the
             month|agenda switch, and the in-hand band pinned above the nav.
     ≤720  : phone padding + bottom-nav runway.                              */
  /* 1281–1599 (a 1366 or 1440 laptop, or an unmaximised window on the
     desk): three columns still, but the month grid must not be the
     narrowest of them. At 292 | month | 400 the grid had 329px at 1366 —
     46px cells with "2 · $…" cut off inside them. Roster and day each give
     up a little; the grid, the page's instrument, gets 454px. */
  @media (max-width: 1599px) and (min-width: 1281px) {
    .layout { grid-template-columns: 232px minmax(0, 1fr) 352px; }
    .cal:not(.admin-mode) .layout { grid-template-columns: minmax(0, 1fr) 352px; }
  }
  /* Up to 1499 the cells are 62–80px: "2 · $590" beside a weather glyph
     needs 63 of the 46–64 inside them and was ending in "$5…". The phone's
     swap applies — the count is the reading, the money is one click in. */
  @media (max-width: 1499px) and (min-width: 1281px) {
    .day-total { display: none; }
    .day-count { display: inline; }
  }
  @media (max-width: 1280px) and (min-width: 1101px) {
    .layout { grid-template-columns: minmax(0, 1fr) 372px; }
    .cal.admin-mode .layout { grid-template-columns: minmax(0, 1fr) 372px; }
    /* Roster spans the full width as a quick-pick shelf above month + day. */
    .cal.admin-mode .layout :global(.cal-panel.rail) {
      grid-column: 1 / -1 !important;
      max-height: 216px;
    }
    .cal.admin-mode .layout :global(.cal-panel.month) {
      border-left: none;
      padding-left: 0;
    }
  }

  @media (max-width: 1100px) {
    .cal {
      /* THE PAGE MUST OWN THE SCROLL HERE. Calendar is a full-bleed route,
         and Shell's `.main.bleed` is `overflow: hidden` at EVERY width
         (Shell.svelte:1542-1551) — bleed pages "own their own scroll inside".
         Above 1100 that is true: the columns are 1fr rows and the inner
         panel bodies scroll. Below 1100 the stack was handed `height: auto;
         overflow: visible`, and the panels and `.dp-body` were opened up with
         it, so the whole page grew past the box that clips it and NOTHING in
         the chain scrolled — the month grid, the roster and the bottom of the
         ledger were simply unreachable on a phone. `flex: 1; min-height: 0`
         sizes the page to the space `.main` actually has (no percentage-
         against-a-flex-item guess) and `overflow-y: auto` gives the stack the
         single long scroll it was designed for. */
      height: auto;
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      -webkit-overflow-scrolling: touch;
      /* Don't hand the fling to the document at the ends — Chrome-on-Android
         reads that as pull-to-refresh (same rule as Shell's .main). */
      overscroll-behavior-y: contain;
      /* Landscape cutout. A 932px phone on its side never reaches the 900 or
         720 blocks below, and `.main.bleed` zeroes Shell's side insets, so
         this is the only place that band gets them. */
      padding-left: calc(var(--s-5) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-5) + env(safe-area-inset-right, 0px));
    }
    /* THE STACK MUST BE ALLOWED ITS HEIGHT. Above 1100 the grid is a flex
       child that fills the viewport and its columns scroll inside. Stacked,
       the same `flex: 1; min-height: 0` let `.cal` shrink the grid to the
       viewport, and because the panels also carry `min-height: 0` their
       auto rows could shrink below their content — so on a phone the Day,
       Month and Roster sections were squeezed to the height of their headers
       and drawn on top of each other ("Browse / September 2026" printed over
       the day's Jobs and Revenue figures). Stacked, the grid and every panel
       size to their content, and `.cal` is the one scroller. */
    .layout {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: none;
      gap: var(--s-6);
      flex: none;
      min-height: auto;
    }
    .cal:not(.admin-mode) .layout { grid-template-columns: minmax(0, 1fr); }
    .layout :global(.cal-panel) { overflow: visible; min-height: auto; }
    .layout :global(.cal-panel > .panel-body) { flex: none; min-height: auto; }
    /* Stacked columns are separated by a horizontal rule, not a vertical one. */
    .cal.admin-mode .layout :global(.cal-panel.month),
    .cal.admin-mode .layout :global(.cal-panel.day-panel),
    .cal:not(.admin-mode) .layout :global(.cal-panel.day-panel) {
      border-left: none;
      padding-left: 0;
    }
    .layout :global(.cal-panel.rail) { max-height: 320px; }
    .dp-body { overflow-y: visible; }
    /* Global .command-band stacks here; let the pulse + nav share row two. */
    .cal-side { flex-wrap: wrap; row-gap: var(--s-3); align-items: flex-end; }
    .grid { grid-template-rows: none; grid-auto-rows: minmax(92px, 1fr); }
  }

  /* ─────── Single-column phone stack ─────── */
  @media (max-width: 900px) {
    .cal {
      padding: var(--s-3)
               calc(var(--s-4) + env(safe-area-inset-right, 0px))
               var(--s-6)
               calc(var(--s-4) + env(safe-area-inset-left, 0px));
      gap: var(--s-3);
    }
    .cal-band { padding: 0 0 var(--s-3); }
    .cal-side { gap: var(--s-3); width: 100%; }
    .layout { gap: var(--s-5); }

    /* Pulse: nowrap children could push past 100vw on a 375px phone — pin to a
       full-width 3-up grid and let each reading truncate in its own track. */
    /* Two readings, not three: "Today · 3 · $1,390" is the sub line directly
       above ("3 jobs today · $1,390 on the board"). The week and the month
       are said nowhere else on a phone, so they keep the row. */
    .cal-stats {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      width: 100%;
    }
    .cs:first-child { display: none; }
    .cs { padding: 0 var(--s-3); }
    .cs:nth-child(2) { padding-left: 0; border-left: none; }

    /* Month nav gets real thumb targets. */
    .month-nav { width: 100%; }
    .nav-btn { width: 44px; height: 44px; }
    .today-btn { flex: 1; height: 44px; }

    /* Readiness strip wraps onto two lines rather than truncating the gaps —
       "1 unassigned" is the whole point of the row. */
    .ready-strip { flex-wrap: wrap; row-gap: 4px; column-gap: var(--s-3); padding: 10px 32px 10px var(--s-2); min-height: 56px; position: relative; }
    .rs-wx { margin-left: 0; width: 100%; }
    /* The chevron rides the strip's right edge, centred — wrapped, it fell to
       a line of its own under the forecast and read as a stray mark. */
    .rs-go { position: absolute; right: var(--s-2); top: 50%; transform: translateY(-50%); margin: 0; }

    /* In hand: pin above the bottom nav. A finger must always be able to put
       the job back down without hunting for the top of the page. */
    .lift-bar {
      position: fixed;
      /* Fixed means viewport-relative, so all three touched edges are
         physical screen edges. Sideways, the cancel button sat under the
         cutout. Bottom is THE clearance formula (app.css breakpoint law) —
         the 76px it replaces happened to land on the same number, but it was
         a second formula, and a second formula is how the first one drifts. */
      left: calc(var(--s-3) + env(safe-area-inset-left, 0px));
      right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
      bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px) + var(--s-3));
      /* The floating layer's own rung, not a number one below the FAB's. */
      z-index: var(--z-fab);
      background: var(--panel-2-fill);
      border-color: var(--accent);
      box-shadow: 0 12px 34px -16px rgba(0,0,0,0.85);
      padding: 10px var(--s-3);
    }
    .lb-cancel, .lb-trash { min-height: 44px; }

    /* Roster: a vertical list inside a page scroll is a scroll-in-a-scroll.
       Flip it to a one-row momentum shelf (same pattern as the global
       .filters scroller) so it reads as a quick-pick strip. */
    .layout :global(.cal-panel.rail) { max-height: none; }
    .cp-list {
      flex-direction: row;
      overflow-x: auto;
      overflow-y: hidden;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      scroll-snap-type: x proximity;
      padding-bottom: 4px;
      mask-image: linear-gradient(90deg, black calc(100% - 28px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 28px), transparent);
    }
    .cp-item {
      flex: 0 0 auto;
      width: 224px;
      min-height: 56px;
      scroll-snap-align: start;
      border-top: none;
      border-left: 1px solid var(--line);
      padding: 8px var(--s-3);
    }
    .cp-item:first-child { border-left: none; padding-left: var(--s-2); }
    .cp-grip, .sj-lift { min-width: 44px; min-height: 44px; width: 44px; padding: 0 16px; }

    .dp-sheet-btn { min-height: 44px; }
    .trash-zone { min-height: 44px; }
    .rec-book { min-height: 44px; padding: 0 14px; }
    .hour-drop { min-height: 44px; }
    .sj-confirm { min-height: 44px; padding: 0 18px; }
    .grid { grid-auto-rows: minmax(76px, auto); }
  }

  /* ─────── AGENDA-FIRST (the phone recomposition) ───────
     The page inverts below 720. Reading order becomes:

       command band → readiness → WEEK SCRUB → DAY LEDGER → month → roster

     which is the order a dispatcher actually asks the questions in. The day
     panel is the body, so a tap on the strip changes what is already on
     screen and nothing scrolls; the month grid — 42 cells that can carry a
     number and two dots at this width — collapses behind its Browse toggle;
     the roster shelf keeps its momentum-strip form exactly and moves under
     the ledger, because "pick a client to book" is the second question, not
     the first. */
  @media (max-width: 720px) {
    .cal {
      /* SIDE INSETS ARE THIS PAGE'S JOB. Shell pads `.main` for the landscape
         cutout at ≤960 — but `.main.bleed` sets `padding: 0`, so a full-bleed
         route gets none of it and must carry its own. Held sideways, the
         command band and the day ledger ran under the camera.
         The bottom is plain runway, NOT the tab-bar clearance formula: that
         formula is for surfaces that FLOAT over the bar (fixed/sticky). The
         bar is an in-flow flex sibling of `.main` inside a 100dvh column
         (Shell.svelte:1533-1540) and carries the home-indicator inset itself,
         so it can never draw over this page — adding `--tabbar-h` + the inset
         here spent ~110px of a phone screen on empty space above a bar that
         was already out of the way. One inset per edge. */
      padding: var(--s-3)
               calc(var(--s-3) + env(safe-area-inset-right, 0px))
               var(--s-6)
               calc(var(--s-3) + env(safe-area-inset-left, 0px));
    }
    /* A manager's calendar has the quick-add disc floating in the corner;
       the roster's last card and grip sat under it at the end of the scroll.
       Same 96px runway Shell gives the padded pages. */
    .cal.admin-mode { padding-bottom: 96px; }
    .grid { grid-auto-rows: minmax(64px, auto); }
    .dow { padding-left: 5px; font-size: var(--t-xs); }
    .day { padding: 5px 6px 0; gap: 3px; }

    /* The inversion. `order` on grid items — the layout is already a single
       column here (the ≤1100 block), so this is pure reading order. */
    .layout :global(.cal-panel.day-panel) { order: 1; }
    .layout :global(.cal-panel.month)     { order: 2; }
    .layout :global(.cal-panel.rail)      { order: 3; }

    /* Collapsed month: the body renders nothing, so it must not also spend a
       section gap proving it. */
    .layout :global(.cal-panel.month.collapsed > .panel-body) { display: none; }

    /* The ledger is the page body now — its own title carries the day. */
    .dp-title { font-size: var(--t-lg); }

    /* THE DAY LEDGER IS THE PAGE BODY HERE, and 7am-8pm is fourteen rows of
       which a normal day fills two. Fourteen empty 44px rules were the phone
       calendar. An hour earns its row by holding a stop, holding a suggested
       recurring visit, or being the hour it is right now (the now-line lives
       inside that row). While something is IN HAND every hour comes back —
       that is when an empty hour is the thing you are aiming at.

       The gate is .live-drag, not .is-armed. Armed is only ONE of the two
       ways a phone puts something in hand: a long-press on a grip starts a
       pointer drag whose lift mode is 'drag', which renders no landing track
       and would have left every empty hour folded away under a finger that
       was carrying a job toward one. .live-drag is on the root for both.
       UNVERIFIED-ON-DEVICE. */
    .cal:not(.live-drag) .hour-row:not(.filled):not(.has-ghost):not(.is-now) { display: none; }
    .cal:not(.live-drag) .hour-row:not(.filled):not(.has-ghost) { min-height: 0; padding: 0; }
    /* An armed empty hour has lost nothing — the row keeps its padding while
       something is in hand — but the landing track carries the touch floor
       itself, because it is the only thing in the row. */
    .hour-drop { min-height: 44px; }
    .hour-hint { display: block; }
  }

  /* The compact month. At 375px each cell is ~50px wide: it can carry a day
     number, ONE warning mark and a count — and that is genuinely all.
     Crew identity, the money figure and the cash dot are the
     first things to go, because none of them change what you'd do next. The
     agenda view carries the detail. */
  @media (max-width: 600px) {
    .day-num { font-size: var(--t-label); }
    .day-marks .crew-dot,
    .crew-more,
    .day .day-cash-dot,
    .day-total { display: none; }
    .day-count { display: inline; }
    .day-wx :global(svg) { width: 10px; height: 10px; }
    /* ONE ROW OF FOUR, not a 2×2. Stacked, the day's four counts were two
       rows of 28px figures — a block as tall as the day's first job — for
       numbers that are small by nature (3, 0, 3). Across, Metric's own
       container query steps each figure to the ~80px track it lands in. */
    .dp-summary {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      row-gap: 0;
    }
    .sum + .sum { border-left: 1px solid var(--line); padding-left: var(--s-2); }
  }

  /* Really narrow (< 480px): stack the amount under the name so the meta line
     can breathe. The hour gutter slims so the card's text column keeps usable
     width on a 375px phone. */
  @media (max-width: 480px) {
    .hour-row { grid-template-columns: 46px minmax(0, 1fr); }
    .hour-label { padding: 8px 4px 0 0; }
    .slot-job {
      grid-template-columns: 46px minmax(0, 1fr) auto;
      grid-template-rows: auto auto;
      row-gap: 5px;
      padding: 10px;
    }
    .sj-main { grid-column: 2; grid-row: 1; }
    .sj-amount {
      grid-column: 2;
      grid-row: 2;
      justify-self: end;
    }
    .sj-lift { grid-column: 3; grid-row: 1 / span 2; align-self: center; }
    /* A job booked ON the hour already has its time in the gutter beside it;
       the card printed "9am" a second time in a 46px column of its own.
       On a phone the card keeps only the status dot and gives the name the
       width. A 9:30 still says 9:30. */
    .slot-job.on-hour { grid-template-columns: auto minmax(0, 1fr) auto; }
    .slot-job.on-hour .sj-time { font-size: 0; align-self: start; padding-top: 6px; }
    .slot-job.on-hour[data-status="sched"] .sj-time { display: none; }
    .slot-job.on-hour[data-status="sched"] .sj-main { grid-column: 1 / span 2; }
    .slot-job.on-hour[data-status="sched"] .sj-amount { grid-column: 1 / span 2; }
    .slot-ghost { grid-template-columns: 46px minmax(0, 1fr); grid-template-rows: auto auto; row-gap: 6px; }
    .slot-ghost .rec-book { grid-column: 2; grid-row: 2; justify-self: start; }
    .ag-open { grid-template-columns: 48px minmax(0, 1fr); grid-template-rows: auto auto; row-gap: 4px; }
    .ag-open .ag-main { grid-column: 2; grid-row: 1; }
    .ag-open .ag-amt { grid-column: 2; grid-row: 2; justify-self: start; }
  }

  /* Reduced motion is handled globally in app.css — every transition on this
     page is a fill/colour change, and the only scripted movement (the reveal
     scroll when a phone taps a day) checks prefers-reduced-motion before it
     asks for smooth behaviour. */
</style>
