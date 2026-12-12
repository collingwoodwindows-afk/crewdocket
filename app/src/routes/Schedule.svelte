<script>
  import { money, todayISO, isoOffsetDays } from '../lib/format.js';
  import { isJobDone } from '../lib/pay.js';
  import { store, scopedJobs, scopedClients, canManage, rescheduleJob } from '../lib/store.svelte.js';
  import { toast } from '../lib/toast.svelte.js';
  import { openJob } from '../lib/drills.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  import Icon from '../lib/Icon.svelte';

  const isAdmin = $derived(canManage());
  const jobs = $derived((isAdmin ? store.jobs : scopedJobs()).filter((j) => !j.contractorId));
  const clients = $derived(isAdmin ? store.clients : scopedClients());
  const clientById = $derived(new Map(clients.map((c) => [c.id, c])));
  const loading = $derived(store.loadState === 'loading');

  const START_H = 7;
  const END_H = 19;
  const HH = 52;

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(id);
  });

  let offset = $state(0);
  let view = $state('week');
  const today = $derived(todayISO());
  const start = $derived(isoOffsetDays(today, offset * 7));
  const days = $derived(Array.from({ length: 7 }, (_, k) => isoOffsetDays(start, k)));
  const end = $derived(days[6]);
  let picked = $state(todayISO());
  const strip = $derived(Array.from({ length: 14 }, (_, k) => isoOffsetDays(start, k)));

  const dateOf = (iso) => new Date(iso + 'T12:00:00');
  const dow = (iso) => dateOf(iso).toLocaleDateString(undefined, { weekday: 'short' });
  const dnum = (iso) => dateOf(iso).getDate();
  const longDay = (iso) => dateOf(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  const rangeLabel = $derived.by(() => {
    const a = dateOf(start), b = dateOf(end);
    const m = (d) => d.toLocaleDateString(undefined, { month: 'short' });
    return m(a) === m(b) ? `${m(a)} ${a.getDate()}–${b.getDate()}` : `${m(a)} ${a.getDate()} – ${m(b)} ${b.getDate()}`;
  });

  const byTime = (a, b) => String(a.time || '99').localeCompare(String(b.time || '99'));
  const byDay = $derived.by(() => {
    const m = new Map();
    for (const j of jobs) {
      if (!j.date) continue;
      if (!m.has(j.date)) m.set(j.date, []);
      m.get(j.date).push(j);
    }
    for (const list of m.values()) list.sort(byTime);
    return m;
  });
  const jobsOn = (iso) => byDay.get(iso) || [];
  const sum = (list) => list.reduce((s, j) => s + (Number(j.total) || 0), 0);
  const weekJobs = $derived(days.flatMap(jobsOn));
  const weekTotal = $derived(sum(weekJobs));
  const unconfirmed = $derived(weekJobs.filter((j) => !isJobDone(j) && j.status !== 'confirmed'));
  const unassigned = $derived(weekJobs.filter((j) => !isJobDone(j) && !crewList(j).length));
  // Review sheet: every open job this week that's unconfirmed or has no crew.
  let reviewOpen = $state(false);
  const toReview = $derived(weekJobs.filter((j) => !isJobDone(j) && (j.status !== 'confirmed' || !crewList(j).length)));
  const openDays = $derived(days.filter((d) => d >= today && jobsOn(d).length === 0));

  const listDays = $derived(days.filter((d) => jobsOn(d).length));

  function crewList(j) {
    if (Array.isArray(j.cleaner)) return j.cleaner.filter(Boolean);
    return j.cleaner ? [j.cleaner] : [];
  }
  const crewOf = (j) => crewList(j).join(', ') || 'Unassigned';
  const nameOf = (j) => j.clientName || clientById.get(j.clientId)?.name || 'Client';
  const initials = (name) =>
    String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const hoursOf = (t) => {
    if (!t) return null;
    const [h, m] = String(t).split(':').map(Number);
    return Number.isFinite(h) ? h + (m || 0) / 60 : null;
  };
  const fmt = (t) => {
    const v = hoursOf(t);
    if (v == null) return 'Any time';
    const h = Math.floor(v), m = Math.round((v - h) * 60);
    const hh = ((h + 11) % 12) + 1;
    return `${hh}${m ? ':' + String(m).padStart(2, '0') : ''}${h >= 12 ? 'pm' : 'am'}`;
  };
  const durOf = (j) => {
    const d = Number(j.durationHours ?? j.hours);
    return Number.isFinite(d) && d > 0 ? d : 1.5;
  };
  const topOf = (j) => (Math.min(Math.max(hoursOf(j.time), START_H), END_H - 0.5) - START_H) * HH + 3;
  const heightOf = (j) => Math.max(durOf(j) * HH - 6, 30);
  const evClass = (j) => (isJobDone(j) ? 'd' : !crewList(j).length || j.status !== 'confirmed' ? 'u' : '');

  const hourLabels = Array.from({ length: END_H - START_H }, (_, i) => {
    const h = START_H + i;
    return h === 12 ? '12pm' : h > 12 ? `${h - 12}` : h === START_H ? `${h}am` : `${h}`;
  });
  const nowTop = $derived.by(() => {
    const d = new Date(now);
    const h = d.getHours() + d.getMinutes() / 60;
    return h >= START_H && h <= END_H ? (h - START_H) * HH : null;
  });

  // A day in hand (an open slot, the picked day) goes into the form.
  // ── Drag to reschedule (desktop week grid) ──
  // Drop a job on another day, or another time in a day; snaps to 15 minutes.
  // One undo puts it back exactly where it was.
  let dragId = $state(null);
  let dropAt = $state(null);   // { day, top } preview while dragging over a column
  const snap = (y) => Math.max(0, Math.min((END_H - START_H) * 4 - 1, Math.round(y / (HH / 4))));
  const timeAt = (q) => { const m = START_H * 60 + q * 15; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  // POINTER drag, not HTML drag-and-drop: HTML DnD never fires for a finger,
  // so on a phone or tablet nothing moved. Mouse: press and move. Touch: hold
  // for a moment (so a normal swipe still scrolls), then drag. Drop targets
  // are any element carrying data-drop-day; data-drop-mode says what the drop
  // does to the time: 'timed' = the time under the finger, 'keep' = same time.
  let drag = null;
  let ghost = null;
  let eatClickUntil = 0;
  function cleanupDrag() {
    if (drag?.timer) clearTimeout(drag.timer);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', cleanupDrag);
    ghost?.remove(); ghost = null;
    drag = null; dragId = null; dropAt = null;
  }
  function beginDrag(x, y) {
    drag.started = true;
    dragId = drag.id;
    const r = drag.node.getBoundingClientRect();
    drag.dx = x - r.left; drag.dy = y - r.top;
    ghost = drag.node.cloneNode(true);
    Object.assign(ghost.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', margin: 0, zIndex: 3000, pointerEvents: 'none', opacity: '0.92', boxShadow: '0 12px 30px rgba(15,23,42,.25)', transform: 'rotate(-1deg)' });
    ghost.removeAttribute('id');
    document.body.appendChild(ghost);
    try { navigator.vibrate?.(12); } catch { /* not a phone */ }
  }
  function hitTest(x, y) {
    const el = document.elementFromPoint(x, y)?.closest?.('[data-drop-day]');
    if (!el) { dropAt = null; return; }
    const day = el.dataset.dropDay, mode = el.dataset.dropMode || 'keep';
    if (mode === 'timed') {
      const r = el.getBoundingClientRect();
      dropAt = { day, mode, top: snap(y - r.top) * (HH / 4), q: snap(y - r.top) };
    } else dropAt = { day, mode, top: null };
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    const far = Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0);
    if (!drag.started) {
      if (drag.touch) { if (!drag.armed && far > 8) cleanupDrag(); return; }
      if (far < 5) return;
      beginDrag(e.clientX, e.clientY);
    }
    e.preventDefault();
    ghost.style.left = e.clientX - drag.dx + 'px';
    ghost.style.top = e.clientY - drag.dy + 'px';
    hitTest(e.clientX, e.clientY);
  }
  async function onUp(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    const was = drag, at = dropAt;
    if (was.started) eatClickUntil = Date.now() + 500;   // the release isn't a tap
    cleanupDrag();
    if (was.started && at) await moveJobTo(was.id, at);
  }
  async function moveJobTo(id, at) {
    const j = store.jobs.find((x) => x.id === id);
    if (!j) return;
    const time = at.mode === 'timed' ? timeAt(at.q) : (j.time || '');
    const d = at.day;
    if (String(j.date).slice(0, 10) === d && (time || '') === (j.time || '')) return;
    const before = { date: String(j.date).slice(0, 10), time: j.time || '' };
    try {
      await rescheduleJob(id, { date: d, time });
      toast.undo(`Moved ${nameOf(j)} to ${dow(d)} ${dnum(d)}${time ? ' · ' + fmt(time) : ''}`, () => rescheduleJob(id, before), { undoVerb: 'move it back' });
    } catch (err) { toast.error('Couldn’t move that job. Try again.'); }
  }
  // use:draggableJob={j} on any job tile.
  function draggableJob(node, j) {
    let job = j;
    const down = (e) => {
      if (!isAdmin || isJobDone(job) || (e.pointerType === 'mouse' && e.button !== 0) || drag) return;
      const touch = e.pointerType !== 'mouse';
      drag = { id: job.id, node, pid: e.pointerId, x0: e.clientX, y0: e.clientY, touch, armed: !touch, started: false };
      if (touch) drag.timer = setTimeout(() => { if (drag && !drag.started) { drag.armed = true; beginDrag(drag.x0, drag.y0); hitTest(drag.x0, drag.y0); } }, 380);
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', cleanupDrag);
    };
    // Once a hold has picked the job up, stop the page scrolling under it.
    const tmove = (e) => { if (drag?.started && drag.node === node) e.preventDefault(); };
    const ctx = (e) => { if (drag?.touch) e.preventDefault(); };   // no long-press menu
    const eat = (e) => { if (Date.now() < eatClickUntil) { e.stopImmediatePropagation(); e.preventDefault(); } };
    node.addEventListener('pointerdown', down);
    node.addEventListener('touchmove', tmove, { passive: false });
    node.addEventListener('contextmenu', ctx);
    node.addEventListener('click', eat, true);
    node.classList.toggle('can-drag', isAdmin && !isJobDone(job));
    return {
      update(n) { job = n; node.classList.toggle('can-drag', isAdmin && !isJobDone(job)); },
      destroy() { node.removeEventListener('pointerdown', down); node.removeEventListener('touchmove', tmove); node.removeEventListener('contextmenu', ctx); node.removeEventListener('click', eat, true); },
    };
  }

  const newJob = (date) => window.dispatchEvent(new CustomEvent('quickadd:job', typeof date === 'string' ? { detail: { date } } : undefined));
  const go = (n) => { offset += n; picked = isoOffsetDays(todayISO(), offset * 7); };
  const pickedJobs = $derived(jobsOn(picked));
  import JobsReview from '../lib/JobsReview.svelte';
  import { dueSeries, bookTarget, freqLabel, effectiveSeries } from '../lib/recurring.js';
  import { bookSeriesOccurrence } from '../lib/store.svelte.js';
  import { actionFailed } from '../lib/firestore.js';
  // Regulars due: standing plans whose next visit is within two weeks (or
  // overdue) and not booked yet. One tap books the visit on the plan's day.
  // Read through effectiveSeries, as Today, Calendar, Clients and the client
  // drill already do: a visit booked by hand covers the plan. Without it this
  // card listed every regular whose next visit was ALREADY on the calendar
  // (all three in the sample book) and Book made a second job the same day.
  const due = $derived(isAdmin ? dueSeries((store.recurringSeries || []).map((s) => effectiveSeries(s, store.jobs || [])), 14) : []);
  let dueAll = $state(false);
  let bookingId = $state(null);
  const clientName = (id) => (store.clients || []).find((c) => c.id === id)?.name || 'Client';
  async function bookDue(s) {
    if (bookingId) return;
    bookingId = s.id;
    try {
      const day = bookTarget(s);
      const jobId = await bookSeriesOccurrence(s.id, day);
      toast.success(`Booked ${clientName(s.clientId)} · ${dow(day)} ${dnum(day)}`);
      if (jobId) setTimeout(() => openJob(jobId), 150);
    } catch (e) { toast.error(actionFailed('book that visit', e)); }
    finally { bookingId = null; }
  }
</script>

<div class="v2 rise">
  <header class="hero">
    <div>
      <p class="eyebrow"><Icon name="calendar" size={14} />Schedule{offset === 0 ? ' · this week' : ''}</p>
      <h1>{rangeLabel}<span class="m"><span class="wide">{' · '}</span>{weekJobs.length} {weekJobs.length === 1 ? 'job' : 'jobs'}, {money(weekTotal)} booked</span></h1>
    </div>
    <div class="hero-acts">
      <div class="seg desk-only" role="group" aria-label="View">
        <button class:on={view === 'week'} aria-pressed={view === 'week'} onclick={() => (view = 'week')}>Week</button>
        <button class:on={view === 'list'} aria-pressed={view === 'list'} onclick={() => (view = 'list')}>List</button>
      </div>
      <button class="btn ic" aria-label="Previous week" onclick={() => go(-1)}><Icon name="arrow-left" size={16} /></button>
      <button class="btn" disabled={offset === 0} onclick={() => go(-offset)}>Today</button>
      <button class="btn ic" aria-label="Next week" onclick={() => go(1)}><Icon name="arrow-right" size={16} /></button>
      <button class="btn" onclick={() => window.dispatchEvent(new CustomEvent('open:daysheet', { detail: { date: picked } }))}><Icon name="sun" size={16} />Day sheet</button>
      {#if isAdmin}<button class="btn" onclick={() => window.dispatchEvent(new CustomEvent('open:nightboard'))}><Icon name="calendar" size={16} />Tomorrow</button>{/if}
      {#if isAdmin}<button class="btn" title="Rain day: move a whole day's jobs" onclick={() => window.dispatchEvent(new CustomEvent('moveday:open', { detail: { date: picked } }))}><Icon name="cloud" size={16} />Move day</button>{/if}
      {#if isAdmin}<button class="btn p" onclick={newJob}><Icon name="plus" size={16} />Job</button>{/if}
    </div>
  </header>

  {#if isAdmin && (unconfirmed.length || unassigned.length)}
    <div class="note-in">
      <Icon name="info" size={16} />
      <span class="grow">
        {#if unassigned.length}<b>{unassigned.length} {unassigned.length === 1 ? 'job has' : 'jobs have'} no crew.</b>{/if}
        {#if unconfirmed.length} {unconfirmed.length} still to confirm with the client.{/if}
      </span>
      <button class="btn" onclick={() => (reviewOpen = true)}>Review</button>
    </div>
  {:else if !loading && openDays.length && offset >= 0}
    <div class="note-in ok">
      <Icon name="check-circle" size={16} />
      <span class="grow"><b>Everything this week is confirmed and crewed.</b> {openDays.length} open {openDays.length === 1 ? 'day' : 'days'} if you want to book more.</span>
    </div>
  {/if}

  {#if due.length}
    <section class="card due" aria-label="Regulars due">
      <div class="head"><h2>Regulars due</h2><span class="sub">{due.length} {due.length === 1 ? 'plan' : 'plans'}</span></div>
      <ul class="due-list">
        {#each (dueAll ? due : due.slice(0, 4)) as d (d.series.id)}
          <li>
            <span class="grow"><b>{clientName(d.series.clientId)}</b><small>{freqLabel(d.series.frequency)} · {d.status.label}{d.series.total ? ' · ' + money(Number(d.series.total)) : ''}</small></span>
            <button class="btn" disabled={bookingId === d.series.id} onclick={() => bookDue(d.series)}>{bookingId === d.series.id ? 'Booking…' : 'Book ' + dow(bookTarget(d.series))}</button>
          </li>
        {/each}
      </ul>
      {#if due.length > 4 && !dueAll}<button class="due-more" onclick={() => (dueAll = true)}>Show all {due.length}</button>{/if}
    </section>
  {/if}

  {#if loading}
    <div class="card skel" aria-busy="true">Loading your schedule…</div>
  {:else}
    {#if view === 'week'}
      <div class="cal desk-only" style="--hh:{HH}px">
        <div class="corner"></div>
        {#each days as d (d)}
          {@const list = jobsOn(d)}
          <div class="h" class:t={d === today}>
            <span>{dow(d)}</span>
            <b>{#if d === today}<em>{dnum(d)}</em>{:else}{dnum(d)}{/if}</b>
            <small class="num">{list.length ? `${list.length} · ${money(sum(list))}` : 'Open'}</small>
          </div>
        {/each}

        <div class="anytime-l">Any time</div>
        {#each days as d (d)}
          <div class="anytime" class:drop={dragId != null} class:over={dropAt?.day === d && dropAt.mode === 'keep'} data-drop-day={d} data-drop-mode="keep" role="list">
            {#each jobsOn(d).filter((j) => hoursOf(j.time) == null) as j (j.id)}
              <button class="ev {evClass(j)}" class:dragging={dragId === j.id} use:draggableJob={j} onclick={() => openJob(j.id)}><b>{nameOf(j)}</b><span>{money(j.total)}</span></button>
            {/each}
          </div>
        {/each}

        <div class="hours">{#each hourLabels as h}<div style="height:{HH}px">{h}</div>{/each}</div>
        {#each days as d (d)}
          {@const timed = jobsOn(d).filter((j) => hoursOf(j.time) != null)}
          <div class="col" class:t={d === today} style="height:{HH * (END_H - START_H)}px" data-drop-day={d} data-drop-mode="timed" role="list">
            {#if dropAt?.day === d && dropAt.mode === 'timed'}<div class="dropline" style="top:{dropAt.top}px" aria-hidden="true">{fmt(timeAt(Math.round(dropAt.top / (HH / 4))))}</div>{/if}
            {#if d === today && nowTop != null}<div class="nowline" style="top:{nowTop}px" aria-hidden="true"></div>{/if}
            {#each timed as j (j.id)}
              <button class="ev {evClass(j)}" class:dragging={dragId === j.id} style="top:{topOf(j)}px;height:{heightOf(j)}px" use:draggableJob={j} onclick={() => openJob(j.id)}>
                <b>{nameOf(j)}</b>
                <span class="num">{fmt(j.time)} · {money(j.total)}</span>
                <span>{isJobDone(j) ? 'Done' : crewOf(j)}</span>
              </button>
            {/each}
            {#if isAdmin && !jobsOn(d).length && d >= today}
              <button class="slot" style="top:{HH + 3}px;height:{HH * 3 - 6}px" onclick={() => newJob(d)}>Open · book a job</button>
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      <div class="stack desk-only">
        {#each listDays as d (d)}
          {@render dayCard(d)}
        {:else}
          <div class="card"><b class="empty-h">Nothing booked {offset === 0 ? 'this week' : 'in this week'}.</b></div>
        {/each}
      </div>
    {/if}

    <div class="phone-only stack">
      <div class="days" role="tablist" aria-label="Pick a day">
        {#each strip as d (d)}
          <button role="tab" aria-selected={picked === d} class:on={picked === d} class:over={dropAt?.day === d} data-drop-day={d} data-drop-mode="keep" onclick={() => (picked = d)}>
            {dow(d)}<b>{dnum(d)}</b><i class:none={!jobsOn(d).length}></i>
          </button>
        {/each}
      </div>
      {@render dayCard(picked)}
      {#each listDays.filter((d) => d > picked).slice(0, 3) as d (d)}
        {@render dayCard(d)}
      {/each}
    </div>
  {/if}
</div>

{#snippet dayCard(d)}
  {@const list = jobsOn(d)}
  <section class="card" class:over={dropAt?.day === d} data-drop-day={d} data-drop-mode="keep">
    <div class="head">
      <h2>{d === today ? 'Today' : longDay(d)}</h2>
      <span class="sub sm num">{list.length} {list.length === 1 ? 'job' : 'jobs'} · {money(sum(list))}</span>
    </div>
    <div class="list">
      {#each list as j (j.id)}
        <button class="job" class:dragging={dragId === j.id} use:draggableJob={j} onclick={() => openJob(j.id)}>
          <span class="time num">{fmt(j.time)}</span>
          <span class="av">{initials(nameOf(j))}</span>
          <span class="grow"><b>{nameOf(j)}</b><span>{j.service || 'Job'} · {crewOf(j)}</span></span>
          {#if isJobDone(j)}<span class="pill g wide">Done</span>
          {:else if !crewList(j).length}<span class="pill w wide"><i></i>No crew</span>
          {:else if j.status !== 'confirmed'}<span class="pill w wide"><i></i>To confirm</span>
          {:else}<span class="pill wide"><i></i>Confirmed</span>{/if}
          <span class="amt num">{money(j.total)}</span>
        </button>
      {:else}
        <p class="sub sm caught">Nothing booked.{#if isAdmin} <button class="btn" onclick={newJob}><Icon name="plus" size={14} />Book a job</button>{/if}</p>
      {/each}
    </div>
  </section>
{/snippet}

<JobsReview bind:open={reviewOpen} jobs={toReview} />

<style>
  :global(.v2 .can-drag) { cursor: grab; -webkit-touch-callout: none; user-select: none; -webkit-user-select: none; }
  :global(.v2 .job.dragging) { opacity: 0.45; }
  :global(.v2 .over) { outline: 2px dashed var(--v2-brand, #047857); outline-offset: -2px; }
  :global(.v2 .ev.dragging) { opacity: 0.45; }
  .dropline { position: absolute; left: 2px; right: 2px; height: 0; border-top: 2px solid var(--v2-brand, #047857); z-index: 3; pointer-events: none; font-size: 10.5px; font-weight: 600; color: var(--v2-brand, #047857); padding-left: 4px; line-height: 1.6; }
  :global(.v2 .anytime.drop) { outline: 1px dashed var(--v2-line-2, #cbd5e1); outline-offset: -3px; }
  .due-list { list-style: none; margin: 8px 0 0; padding: 0; display: grid; }
  .due-list li { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--v2-line); }
  .due-list li:first-child { border-top: 0; }
  .due-list .grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .due-list b { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .due-list small { font-size: 12px; color: var(--v2-mute); }
  .due-more { all: unset; cursor: pointer; margin-top: 6px; min-height: 40px; display: inline-flex; align-items: center; color: var(--v2-brand-ink, #047857); font-weight: 600; font-size: 14px; }
</style>
