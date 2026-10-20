<script>
  // RecurringPanel — the standing-plan surface inside ClientDrill.
  //
  // Repeat customers on a cadence are the economic core of the business, so
  // this panel has to answer four questions without being asked:
  //
  //   what's due now      → status dot + the Book button carries the date
  //   what's coming       → the projected run, marked where a job already exists
  //   what's drifted      → observed gap vs the plan's promised interval,
  //                         and any place the plan and the calendar disagree
  //   what it's worth     → price/visit × visits/year, per plan and in total
  //
  // The no-auto-fire covenant holds: nothing here books itself. Every job on
  // the calendar came from a human pressing Book. What changed is that the
  // DUE work is now impossible to miss and exactly one tap away.

  import { store, updateSeries, createSeries, deleteSeries, bookSeriesOccurrence, skipSeriesOccurrence, cleanerOptions } from './store.svelte.js';
  import { displayName } from './people.js';
  import {
    FREQUENCIES, freqLabel, seriesStatus, suggestSeries, firstOccurrence,
    nextNOccurrences, computeNextDate, annualValue, standingValue, bookTarget,
    cadenceHealth, reconcileSeries, freqDays, todayISO, normISO, effectiveSeries
  } from './recurring.js';
  import { avgGapDays, isJobDone } from './pay.js';
  import { openJob } from './drills.svelte.js';
  import { money, moneyExact, relativeDay, dayInSentence, fmtTime, displayCleaner } from './format.js';
  import { serviceTitleLabel } from './trades.js';
  import Icon from './Icon.svelte';
  import ActionMenu from './ActionMenu.svelte';
  import Button from './Button.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import { toast } from './toast.svelte.js';
  // ONE failure voice: the action in the operator's words, then the reason in
  // plain English. Raw exception text never reaches a toast.
  import { actionFailed } from './firestore.js';
  // One copy route for the whole app: clipboard, and when the clipboard
  // refuses (routine in an iOS webview) an on-screen Copy action instead of
  // a dead "Could not copy".
  import { copyText } from './share.js';

  let { clientId = null } = $props();

  const client = $derived(clientId != null ? store.clients.find(c => c.id === clientId) : null);
  const clientJobs = $derived(clientId != null ? store.jobs.filter(j => j.clientId === clientId) : []);
  const series = $derived((store.recurringSeries || []).filter(s => s.clientId === clientId));

  const DOW = [['', 'Any day'], ['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['0', 'Sun']];
  // The crew picker: the team roster and everyone assigned work, and never
  // drop a name a live plan is already using.
  const CLEANERS = $derived.by(() => {
    const byKey = new Map();
    const add = (raw) => {
      const v = String(raw || '').trim();
      if (!v) return;
      const k = v.toLowerCase();
      if (!byKey.has(k)) byKey.set(k, v);
    };
    for (const k of cleanerOptions()) add(displayName(k));
    for (const j of store.jobs || []) add(j?.cleaner);
    for (const s of series) add(s?.cleaner);
    return ['', ...Array.from(byKey.values()).sort((a, b) => a.localeCompare(b))];
  });

  // ── Derived view of every plan ───────────────────────────────────
  // One pass builds status, the projected run, the cadence read and the
  // plan-vs-calendar reconciliation, so the markup below never recomputes
  // date math inside the template.
  const rows = $derived.by(() => {
    const today = todayISO();
    // Client-wide cadence fallback: a plan booked fewer than twice can't
    // speak to its own rhythm, but the client's service history can.
    const clientDone = clientJobs
      .filter(isJobDone)
      .map(j => normISO(j.date))
      .filter(Boolean)
      .sort();

    return series.map(s => {
      // The plan as the calendar has it: a visit booked by hand (New job,
      // not this panel's Book) counts, so Book offers the visit AFTER it
      // instead of a second job on the same day.
      const eff = effectiveSeries(s, clientJobs);
      const status = seriesStatus(eff, 14, today);
      const recon = reconcileSeries(s, clientJobs, today);
      const doneOnPlan = recon.jobs.filter(x => isJobDone(x.job)).map(x => x.date);
      const gap = avgGapDays(doneOnPlan.length >= 2 ? doneOnPlan : clientDone);
      const interval = freqDays(s.frequency);
      // Project from wherever the plan will actually resume — an overdue
      // plan's stored nextDate is in the past, and running the projection
      // off it printed a "coming up" strip full of dates that already went by.
      const projFrom = status.days != null && status.days < 0 ? firstOccurrence(eff, today) : status.next;
      const proj = s.active
        ? nextNOccurrences(eff, 6, projFrom).filter(d => d > today && d !== status.next).slice(0, 3)
        : [];
      // ── What the plan has actually DELIVERED ──────────────────────
      // The panel projected forward and remembered nothing. A standing plan
      // is the one record in the book that exists purely to accumulate, and
      // the question its owner asks first — "has this actually been running,
      // and what has it brought in?" — had no answer anywhere on screen.
      // reconcileSeries already resolves every job this plan created; the
      // past half of that list is the plan's own history.
      const past = recon.jobs.filter(x => x.date < today).reverse();   // newest first
      const served = past.filter(x => isJobDone(x.job));
      const servedRevenue = served.reduce((sum, x) => sum + (Number(x.job.total) || 0), 0);
      return {
        s,
        status,
        recon,
        proj,
        past,
        served: served.length,
        booked: past.length,
        servedRevenue,
        firstServed: past.length ? past[past.length - 1].date : '',
        cadence: cadenceHealth(s, gap),
        annual: annualValue(s),
        bookAt: bookTarget(eff, today),
        coveredBy: eff.coveredBy && eff.coveredBy.recurringSeriesId !== s.id ? eff.coveredBy : null,
        // "Overdue" is normal — a week late on a monthly plan is life. A plan
        // more than a full interval past due has genuinely stalled, and
        // stepping it one cycle at a time would never catch it up.
        stalled: status.days != null && status.days < -interval,
        catchUpTo: firstOccurrence(eff, today)
      };
    }).sort((a, b) => {
      if (a.s.active !== b.s.active) return a.s.active ? -1 : 1;
      return (a.status.days ?? 9e9) - (b.status.days ?? 9e9);
    });
  });

  const standing = $derived(standingValue(series));
  const activeCount = $derived(series.filter(s => s.active).length);
  const pausedCount = $derived(series.filter(s => !s.active).length);
  const dueNow = $derived(rows.filter(r => r.status.days != null && r.status.days <= 0).length);
  // Delivered-to-date across every plan on this client — the counterweight to
  // the /yr projection in the same header. Projected revenue with no realized
  // figure beside it is a promise nobody can check.
  const deliveredRevenue = $derived(rows.reduce((s, r) => s + r.servedRevenue, 0));
  const deliveredVisits = $derived(rows.reduce((s, r) => s + r.served, 0));

  // Which plan's history is expanded. One at a time — a client with four
  // plans should not be able to unroll four ledgers into one panel.
  let openHistory = $state(null);
  function toggleHistory(id) { openHistory = openHistory === id ? null : id; }

  // ── The empty state, told from THIS client's history ──────────────
  // "No standing plan yet" named nothing that would fill it. suggestSeries
  // already reads the client's real cadence off their job history; saying it
  // out loud turns the empty state into an argument for pressing the button.
  const seedRead = $derived.by(() => {
    if (series.length || !client) return null;
    const seed = suggestSeries(client, clientJobs);
    const visits = seed._visits || 0;
    if (visits < 2 || !Number.isFinite(seed._observedGap)) return null;
    return {
      visits,
      gap: Math.round(seed._observedGap),
      label: freqLabel(seed.frequency),
      worth: annualValue({ total: seed.total, frequency: seed.frequency })
    };
  });

  // ── Copy the plan ─────────────────────────────────────────────────
  // The plan gets retyped into a text to the client ("you're on every two
  // weeks, $120, next visit Thursday") more often than anything else here.
  let copiedId = $state(null);
  let copyTimer = null;
  async function copyPlan(r) {
    const bits = [
      r.s.service || 'Recurring service',
      freqLabel(r.s.frequency).toLowerCase(),
      moneyExact(r.s.total) + ' per visit',
      'next visit ' + relativeDay(r.bookAt) + (r.s.time ? ' at ' + fmtTime(r.s.time) : '')
    ];
    if (r.s.cleaner) bits.push('crew: ' + displayCleaner(r.s.cleaner));
    // The inline "Copied" tick only lights when the clipboard actually took
    // it; when it refused, share.js is holding the text on screen behind a
    // Copy action, and a tick claiming success would be a lie.
    if (await copyText(bits.join(' · '), 'Plan')) {
      copiedId = r.s.id;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copiedId = null; }, 1600);
    }
  }

  // ── Action guards ────────────────────────────────────────────────
  // The Book button used to have no in-flight guard: a double tap on mobile
  // fired bookSeriesOccurrence twice, creating two jobs and advancing the
  // series two cycles. Every mutation now takes a per-plan lock.
  let pending = $state({});
  let confirmDel = $state(null);   // series id awaiting a delete confirmation
  let confirmOpen = $state(false); // bound to ConfirmInline
  const isBusy = (id) => !!pending[id];
  // `verb` is what the operator was trying to do, in their words: the
  // failure sentence names it ("Couldn't book that visit — you're offline.")
  // instead of the generic "Failed:" plus whatever Firebase said.
  async function run(id, verb, fn) {
    if (pending[id]) return;
    pending = { ...pending, [id]: true };
    try { await fn(); }
    catch (e) { toast.error(actionFailed(verb, e)); }
    finally { const { [id]: _drop, ...rest } = pending; pending = rest; }
  }

  function bookRow(r) {
    return run(r.s.id, 'book that visit', async () => {
      // Pass the target explicitly. An overdue plan's nextDate sits in the
      // past, and booking a job onto a date that has already gone by drops
      // work behind the calendar cursor where nobody sees it.
      const jobId = await bookSeriesOccurrence(r.s.id, r.bookAt);
      toast.success('Booked ' + dayInSentence(r.bookAt) + ' — job on the calendar');
      // Straight handoff — openDrill already closes whatever is open before
      // it claims the slot, so the timer only bought a blank frame.
      if (jobId) openJob(jobId);
    });
  }
  function skipRow(r) {
    return run(r.s.id, 'skip this cycle', async () => {
      // Skipping a stalled plan one cycle at a time never catches it up —
      // it just moved the overdue date to a slightly less overdue date and
      // looked like nothing happened. A stalled plan skips to its next real
      // slot instead.
      if (r.stalled) {
        await updateSeries(r.s.id, { nextDate: r.catchUpTo });
        toast.info('Skipped to ' + relativeDay(r.catchUpTo));
      } else {
        await skipSeriesOccurrence(r.s.id);
        toast.info('Skipped this cycle');
      }
    });
  }
  function catchUp(r) {
    return run(r.s.id, 'move the plan forward', async () => {
      await updateSeries(r.s.id, { nextDate: r.catchUpTo });
      toast.info('Plan moved to ' + relativeDay(r.catchUpTo));
    });
  }
  function resync(r, to) {
    return run(r.s.id, 'resync this plan', async () => {
      await updateSeries(r.s.id, {
        lastServiced: to,
        nextDate: computeNextDate({ ...r.s, lastServiced: to }, to)
      });
      toast.success('Plan resynced to the calendar');
    });
  }
  function togglePause(r) {
    return run(r.s.id, r.s.active ? 'pause this plan' : 'resume this plan', async () => {
      await updateSeries(r.s.id, { active: !r.s.active });
      toast.info(r.s.active ? 'Plan paused' : 'Plan resumed');
    });
  }
  function askDelete(r) { confirmDel = r.s.id; confirmOpen = true; }
  function remove(r) {
    confirmDel = null;
    return run(r.s.id, 'remove this plan', async () => {
      await deleteSeries(r.s.id);
      toast.success('Plan removed');
    });
  }

  // ── Editor ───────────────────────────────────────────────────────
  let editing = $state(null);   // series id | 'new' | null
  let draft = $state(null);
  let busy = $state(false);

  // The visit date the plan will land on, given the cadence in the draft.
  // Shown and editable, because changing "monthly" to "weekly" used to leave
  // nextDate a month out: the plan said one thing and the schedule did
  // another, with nothing on screen admitting it.
  function previewNext(d) {
    return firstOccurrence({
      frequency: d.frequency,
      dayOfWeek: d.dayOfWeek,
      startDate: d.anchorStart,
      lastServiced: d.anchorLast
    });
  }
  function cadenceChanged() {
    if (draft && !draft.dateTouched) draft.nextDate = previewNext(draft);
  }

  function startNew() {
    const seed = suggestSeries(client, clientJobs);
    const base = {
      service: seed.service,
      total: seed.total,
      cleaner: seed.cleaner,
      frequency: seed.frequency,
      dayOfWeek: seed.dayOfWeek,
      time: seed.time,
      anchorStart: seed.startDate,
      anchorLast: seed.lastServiced,
      dateTouched: false,
      fromHistory: Number.isFinite(seed._observedGap) && seed._visits >= 2
        ? { gap: seed._observedGap, visits: seed._visits }
        : null
    };
    draft = { ...base, nextDate: previewNext(base) };
    editing = 'new';
    confirmDel = null;
  }
  function startEdit(s) {
    const base = {
      service: s.service || '',
      total: s.total ?? 0,
      cleaner: s.cleaner || '',
      frequency: s.frequency,
      dayOfWeek: s.dayOfWeek ?? '',
      time: s.time || '09:00',
      anchorStart: normISO(s.startDate),
      anchorLast: normISO(s.lastServiced),
      dateTouched: false,
      fromHistory: null
    };
    draft = { ...base, nextDate: normISO(s.nextDate) || previewNext(base), origNext: normISO(s.nextDate) };
    editing = s.id;
    confirmDel = null;
  }
  function cancel() { editing = null; draft = null; }

  const draftError = $derived.by(() => {
    if (!draft) return '';
    if (!String(draft.service || '').trim()) return 'Give the plan a service name.';
    if (!(Number(draft.total) >= 0)) return 'Price per visit must be a number.';
    if (!normISO(draft.nextDate)) return 'Pick the date of the next visit.';
    return '';
  });
  const draftPast = $derived(draft && normISO(draft.nextDate) && normISO(draft.nextDate) < todayISO());
  const draftAnnual = $derived(draft ? annualValue({ total: draft.total, frequency: draft.frequency }) : 0);

  async function save() {
    if (busy || draftError) return;
    busy = true;
    try {
      const next = normISO(draft.nextDate);
      if (editing === 'new') {
        await createSeries({
          clientId,
          service: String(draft.service).trim(),
          total: Number(draft.total) || 0,
          frequency: draft.frequency,
          dayOfWeek: draft.dayOfWeek,
          time: draft.time,
          cleaner: draft.cleaner,
          // startDate anchors the cadence — the day-of-month for a monthly
          // plan, the "2nd Thursday" slot for a route-day plan. It has to be
          // the date the owner actually chose, or the run drifts off the
          // slot they picked. (It was also being stamped from
          // toISOString(), which is UTC: any plan created after 8pm local
          // was born a day in the future.)
          startDate: next,
          lastServiced: draft.anchorLast || next,
          nextDate: next
        });
        toast.success('Recurring plan created');
      } else {
        const fields = {
          service: String(draft.service).trim(),
          total: Number(draft.total) || 0,
          frequency: draft.frequency,
          dayOfWeek: draft.dayOfWeek,
          time: draft.time,
          cleaner: draft.cleaner,
          nextDate: next
        };
        // Re-anchor the cadence ONLY when the visit date actually moved.
        // Re-stamping startDate on every save would quietly re-anchor a
        // "31st of the month" plan to a clamped 28th, and it could never
        // find the 31st again.
        if (next !== draft.origNext) fields.startDate = next;
        await updateSeries(editing, fields);
        toast.success('Plan updated');
      }
      cancel();
    } catch (e) { toast.error(actionFailed(editing === 'new' ? 'create that plan' : 'save this plan', e)); }
    finally { busy = false; }
  }
</script>

<section class="rec">
  <header class="rec-head">
    <h4><Icon name="clock" size={13} /> Recurring plan</h4>
    {#if series.length}
      <p class="rec-sum">
        <span class="num">{money(standing)}</span><span class="unit">/yr</span>
        <span class="sep">·</span>
        <span class="num">{activeCount}</span> active
        {#if pausedCount}<span class="sep">·</span><span class="num">{pausedCount}</span> paused{/if}
        <!-- Projection and delivery, side by side. A /yr figure with no
             realized number beside it is a promise nobody can check. -->
        {#if deliveredVisits}
          <span class="sep">·</span>
          <span class="num">{money(deliveredRevenue)}</span> delivered over
          <span class="num">{deliveredVisits}</span> visit{deliveredVisits === 1 ? '' : 's'}
        {/if}
        {#if dueNow}<span class="sep">·</span><span class="rec-due"><span class="dot" data-tone="due"></span><span class="num">{dueNow}</span> due</span>{/if}
      </p>
    {/if}
    <!-- With no plans the empty state below carries the action (and says what
         it would be worth), so the header does not print a second copy of it. -->
    {#if !editing && series.length}
      <Button variant="ghost" size="sm" onclick={startNew}>
        {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
        {#snippet children()}Add another{/snippet}
      </Button>
    {/if}
  </header>

  {#if editing}
    <div class="ed">
      <div class="ed-row">
        <label class="ed-f ed-grow">
          <span class="lab">Service</span>
          <input type="text" bind:value={draft.service} placeholder={serviceTitleLabel()} />
        </label>
        <label class="ed-f ed-price">
          <span class="lab">Price / visit</span>
          <input type="number" inputmode="decimal" min="0" step="1" bind:value={draft.total} />
        </label>
      </div>
      <div class="ed-row">
        <label class="ed-f">
          <span class="lab">Frequency</span>
          <select bind:value={draft.frequency} onchange={cadenceChanged}>
            {#each FREQUENCIES as f (f.key)}<option value={f.key}>{f.label}</option>{/each}
          </select>
        </label>
        <label class="ed-f">
          <span class="lab">Route day</span>
          <select bind:value={draft.dayOfWeek} onchange={cadenceChanged}>
            {#each DOW as [v, l] (v)}<option value={v}>{l}</option>{/each}
          </select>
        </label>
        <label class="ed-f">
          <span class="lab">Time</span>
          <input type="time" bind:value={draft.time} />
        </label>
        <label class="ed-f">
          <span class="lab">Crew</span>
          <select bind:value={draft.cleaner}>
            <!-- Labels title-cased: the owner's key read "dana northfield". -->
            {#each CLEANERS as c (c)}<option value={c}>{c ? displayCleaner(c) : '— any'}</option>{/each}
          </select>
        </label>
        <label class="ed-f ed-date">
          <span class="lab">{editing === 'new' ? 'First visit' : 'Next visit'}</span>
          <input type="date" bind:value={draft.nextDate} oninput={() => { draft.dateTouched = true; }} />
        </label>
      </div>

      <p class="ed-read">
        {#if draft.fromHistory}
          <span class="dot" data-tone="info"></span>
          Cadence read from {draft.fromHistory.visits} past visits, about {draft.fromHistory.gap} days apart.
          <span class="sep">·</span>
        {/if}
        Worth <span class="num">{money(draftAnnual)}</span>/yr at this cadence.
      </p>
      {#if draftError}
        <p class="ed-warn"><span class="dot" data-tone="bad"></span>{draftError}</p>
      {:else if draftPast}
        <p class="ed-warn"><span class="dot" data-tone="warn"></span>That date has already passed — the job would land behind today on the calendar.</p>
      {/if}

      <div class="ed-act">
        <Button variant="ghost" size="sm" onclick={cancel}>{#snippet children()}Cancel{/snippet}</Button>
        <Button variant="primary" size="sm" loading={busy} disabled={!!draftError} onclick={save}>
          {#snippet children()}{editing === 'new' ? 'Create plan' : 'Save plan'}{/snippet}
        </Button>
      </div>
    </div>
  {/if}

  {#if rows.length}
    <ul class="plans">
      {#each rows as r (r.s.id)}
        <li class="plan" class:paused={!r.s.active} data-status={r.status.key}>
          <div class="plan-body">
            <p class="plan-l1">
              <span class="p-svc">{r.s.service || 'Recurring service'}</span>
              <span class="p-freq">{freqLabel(r.s.frequency)}</span>
              <span class="p-money num">{moneyExact(r.s.total)}<span class="unit">/visit</span></span>
              <span class="p-year num">{money(r.annual)}<span class="unit">/yr</span></span>
            </p>

            <p class="plan-l2">
              <span class="p-due"><span class="dot" data-tone={r.status.key}></span>{r.status.label}</span>
              {#if r.s.active}
                <span class="sep">·</span><span class="nw">{relativeDay(r.status.next)}</span>
                {#if r.s.time}<span class="sep">·</span><span class="nw">{fmtTime(r.s.time)}</span>{/if}
                {#if r.s.cleaner}<span class="sep">·</span><span class="nw">{displayCleaner(r.s.cleaner)}</span>{/if}
              {:else}
                <span class="sep">·</span>resume to book
              {/if}
            </p>

            {#if r.s.active && r.proj.length}
              <p class="plan-proj">
                <span class="lab">Then</span>
                {#each r.proj as d, i (d + i)}
                  <span class="pj num" class:on={r.recon.booked.has(d)} title={r.recon.booked.has(d) ? 'Already on the calendar' : 'Projected'}>{relativeDay(d)}</span>
                {/each}
              </p>
            {/if}

            {#if r.recon.upcoming.length}
              <p class="plan-note">
                <span class="dot" data-tone="ok"></span>
                <span class="nt">On the calendar</span>
                {#each r.recon.upcoming.slice(0, 2) as u (u.job.id)}
                  <button class="lnk num" type="button" onclick={() => openJob(u.job.id)}>{relativeDay(u.date)}</button>
                {/each}
              </p>
            {/if}

            {#if r.coveredBy}
              <p class="plan-note">
                <span class="dot" data-tone="ok"></span>
                <span class="nt">Booked by hand for {relativeDay(r.coveredBy.date)} — counted as this plan's visit.</span>
                <button class="lnk" type="button" onclick={() => openJob(r.coveredBy.id)}>Open job</button>
              </p>
            {/if}
            {#each r.recon.flags as f (f.key)}
              <p class="plan-note">
                <span class="dot" data-tone={f.key === 'duplicate' ? 'warn' : 'bad'}></span>
                <span class="nt">{f.label}</span>
                {#if f.resyncTo}
                  <button class="lnk" type="button" disabled={isBusy(r.s.id)} onclick={() => resync(r, f.resyncTo)}>Resync plan</button>
                {:else if f.jobId != null}
                  <button class="lnk" type="button" onclick={() => openJob(f.jobId)}>Open job</button>
                {/if}
              </p>
            {/each}

            {#if r.s.active && r.cadence.key === 'behind'}
              <p class="plan-note">
                <span class="dot" data-tone="warn"></span>
                <span class="nt">{r.cadence.label} — drifting off cadence</span>
              </p>
            {/if}

            {#if r.s.active && r.stalled}
              <p class="plan-note">
                <span class="dot" data-tone="bad"></span>
                <span class="nt">More than a full cycle behind — this plan has stalled</span>
                <button class="lnk" type="button" disabled={isBusy(r.s.id)} onclick={() => catchUp(r)}>Move to {relativeDay(r.catchUpTo)}</button>
              </p>
            {/if}

            <!-- ── What this plan has delivered ─────────────────────────────
                 A standing plan exists to accumulate. The track record was
                 nowhere on this panel, so a plan that had quietly stopped
                 producing looked identical to one that never started. -->
            {#if r.booked > 0}
              <p class="plan-hist">
                <span class="lab">Served</span>
                <span class="num hv">{r.served}</span> of <span class="num hv">{r.booked}</span> booked
                {#if r.servedRevenue > 0}
                  <span class="sep">·</span><span class="num hv">{money(r.servedRevenue)}</span> collected value
                {/if}
                {#if r.firstServed}<span class="sep">·</span>since {relativeDay(r.firstServed)}{/if}
                <button class="lnk" type="button" aria-expanded={openHistory === r.s.id} onclick={() => toggleHistory(r.s.id)}>
                  {openHistory === r.s.id ? 'Hide visits' : 'All visits'}
                </button>
              </p>
              {#if openHistory === r.s.id}
                <ul class="hist">
                  {#each r.past.slice(0, 12) as x (x.job.id)}
                    <li class="hist-row">
                      <span class="dot" data-tone={isJobDone(x.job) ? 'ok' : 'warn'}></span>
                      <button class="lnk hist-d num" type="button" onclick={() => openJob(x.job.id)}>{relativeDay(x.date)}</button>
                      <span class="hist-s">{isJobDone(x.job) ? 'Done' : 'Never closed off'}</span>
                      <span class="hist-m num">{moneyExact(x.job.total)}</span>
                    </li>
                  {/each}
                  {#if r.past.length > 12}
                    <li class="hist-more">{r.past.length - 12} earlier visit{r.past.length - 12 === 1 ? '' : 's'} not shown</li>
                  {/if}
                </ul>
              {/if}
            {:else if r.s.active}
              <p class="plan-hist">
                <span class="lab">Served</span>
                <span class="nt">Nothing booked from this plan yet. Book puts the next visit on the calendar.</span>
              </p>
            {/if}
          </div>

          <div class="plan-act">
            {#if confirmDel === r.s.id}
              <ConfirmInline
                bind:open={confirmOpen}
                label="Delete plan? Booked jobs stay on the calendar."
                confirmLabel="Delete"
                cancelLabel="Keep"
                onconfirm={() => remove(r)}
                oncancel={() => { confirmDel = null; }}
              />
            {:else}
              {#if r.s.active}
                <button class="act go" type="button" disabled={isBusy(r.s.id)} onclick={() => bookRow(r)}
                        title="Create the job on {r.bookAt}">
                  <Icon name="calendar" size={12} />
                  <span class="act-t">{r.recon.flags.some(f => f.key === 'duplicate') ? 'Book anyway' : 'Book'} {relativeDay(r.bookAt)}</span>
                </button>
                <button class="act" type="button" disabled={isBusy(r.s.id)} onclick={() => skipRow(r)}
                        title={r.stalled ? 'Skip the missed cycles — move the plan to ' + r.catchUpTo : 'Skip this cycle, keep the plan'}>Skip</button>
              {/if}
              <!-- Four unlabeled icons (pause, copy, edit, delete) wrapped onto
                   a second row on a phone. The two daily verbs stay buttons;
                   the rest live behind one labelled menu. Copy still STAGES,
                   never sends: the plan goes to the clipboard for a human. -->
              <ActionMenu label="Plan actions" items={[
                { key: 'pause', label: r.s.active ? 'Pause plan' : 'Resume plan', icon: r.s.active ? 'snooze' : 'check', disabled: isBusy(r.s.id), onclick: () => togglePause(r) },
                { key: 'copy', label: 'Copy plan summary', icon: 'copy', hint: 'A line you can paste into a message', onclick: () => copyPlan(r) },
                { key: 'edit', label: 'Edit plan', icon: 'edit', onclick: () => startEdit(r.s) },
                { key: 'sep', sep: true },
                { key: 'delete', label: 'Delete plan', icon: 'trash', danger: true, onclick: () => askDelete(r) }
              ]} />
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {:else if !editing}
    <!-- The empty state names what would fill it, in THIS client's numbers,
         and carries the action. A generic sentence about recurring revenue
         made the same argument to a four-year regular and to a one-off. -->
    <div class="rec-empty">
      {#if seedRead}
        <p class="re-line">
          They've been cleaned <span class="num">{seedRead.visits}</span> times, about
          <span class="num">{seedRead.gap}</span> days apart — that's a
          <strong>{seedRead.label.toLowerCase()}</strong> rhythm already running without a plan behind it.
        </p>
        <p class="re-sub">
          Put it on a plan and it's worth <span class="num">{money(seedRead.worth)}</span>/yr you never have to chase.
          The cadence, crew, service and price are pre-filled from their history — nothing books itself.
        </p>
      {:else}
        <p class="re-line">No standing plan yet.</p>
        <p class="re-sub">
          A plan holds the cadence, price, crew and route day, and puts the next
          visit one tap from the calendar. It never books on its own.
        </p>
      {/if}
      <Button variant="secondary" size="sm" onclick={startNew}>
        {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
        {#snippet children()}{seedRead ? 'Set up from their history' : 'Set up recurring'}{/snippet}
      </Button>
    </div>
  {/if}
</section>

<style>
  .rec { display: flex; flex-direction: column; gap: var(--s-3); }

  .rec-head {
    display: flex; align-items: center; justify-content: space-between;
    gap: var(--s-3); flex-wrap: wrap;
  }
  .rec-head h4 {
    margin: 0; display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
  }
  .rec-sum {
    margin: 0; flex: 1 1 100%; order: 3; min-width: 0;
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
  }
  .rec-sum .num { color: var(--ink-1); font-weight: 600; }
  .rec-due { display: inline-flex; align-items: center; gap: 5px; }

  .unit { color: var(--ink-3); font-weight: 500; }
  .sep { color: var(--ink-4); }
  .nw { white-space: nowrap; }
  .lab {
    font-size: var(--t-label); font-weight: 600; color: var(--ink-3);
    letter-spacing: 0.01em;
  }

  /* Tone lives in the dot; the words stay ink. */
  .dot {
    width: 6px; height: 6px; border-radius: 50%; flex: none;
    background: var(--ink-4);
  }
  .dot[data-tone="overdue"], .dot[data-tone="bad"] { background: var(--negative); }
  .dot[data-tone="due"], .dot[data-tone="due-soon"] { background: var(--cwc-cobalt); }
  .dot[data-tone="warn"] { background: var(--warning); }
  .dot[data-tone="ok"]   { background: var(--positive); }
  .dot[data-tone="info"] { background: var(--cwc-cobalt); }
  .dot[data-tone="upcoming"], .dot[data-tone="paused"] { background: var(--ink-4); }

  /* ── Editor ── */
  .ed {
    display: flex; flex-direction: column; gap: 10px;
    padding: var(--s-3);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--panel-2);
  }
  .ed-row { display: flex; gap: 8px; flex-wrap: wrap; }
  .ed-f { display: flex; flex-direction: column; gap: 4px; min-width: 96px; }
  .ed-f.ed-grow { flex: 1; min-width: 150px; }
  .ed-f.ed-price { width: 104px; }
  .ed-f.ed-date { width: 148px; }
  .ed-f input, .ed-f select {
    appearance: none;
    background: var(--bg-1);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit; font-size: var(--t-sm);
    min-height: 34px; padding: 6px 9px; width: 100%;
  }
  .ed-f input:focus, .ed-f select:focus { outline: none; border-color: var(--accent-edge); }
  .ed-read, .ed-warn {
    margin: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.5;
  }
  .ed-read .num { color: var(--ink-1); font-weight: 600; }
  .ed-warn { color: var(--ink-2); }
  .ed-act { display: flex; gap: 6px; justify-content: flex-end; }

  /* ── Plans — hairline-ruled rows, not cards ── */
  .plans { list-style: none; margin: 0; padding: 0; }
  .plan {
    position: relative;
    display: grid; grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--s-3); align-items: start;
    padding: 11px 0 11px 11px;
  }
  .plan + .plan { border-top: 1px solid var(--line); }
  /* One cobalt rail marks the plans that want attention. */
  .plan::before {
    content: ''; position: absolute; left: 0; top: 11px; bottom: 11px;
    width: 2px; border-radius: 1px; background: transparent;
  }
  .plan[data-status="overdue"]::before,
  .plan[data-status="due"]::before,
  .plan[data-status="due-soon"]::before { background: var(--cwc-cobalt); }
  .plan.paused { opacity: 0.62; }

  .plan-body { min-width: 0; display: flex; flex-direction: column; gap: 4px; }

  .plan-l1 {
    margin: 0; display: flex; align-items: baseline; gap: 8px;
    min-width: 0; flex-wrap: wrap;
  }
  .p-svc {
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    min-width: 0; max-width: 100%;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .p-freq { font-size: var(--t-label); font-weight: 600; color: var(--cwc-cobalt); white-space: nowrap; }
  .p-money { font-size: var(--t-label); font-weight: 600; color: var(--ink-2); white-space: nowrap; }
  .p-year  { font-size: var(--t-label); font-weight: 600; color: var(--ink-1); white-space: nowrap; }

  .plan-l2 {
    margin: 0; display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
  }
  .p-due {
    display: inline-flex; align-items: center; gap: 5px;
    font-weight: 600; color: var(--ink-1); white-space: nowrap;
  }

  .plan-proj {
    margin: 1px 0 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    font-size: var(--t-label); color: var(--ink-3);
  }
  .pj { font-weight: 600; color: var(--ink-3); white-space: nowrap; }
  /* A projected date that already has a job behind it reads as committed. */
  .pj.on { color: var(--ink-1); text-decoration: underline; text-decoration-color: var(--line-3); text-underline-offset: 3px; }

  .plan-note {
    margin: 1px 0 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.5;
  }
  .nt { min-width: 0; }
  .lnk {
    appearance: none; background: none; border: 0; padding: 0;
    font: inherit; font-size: var(--t-label); font-weight: 600;
    color: var(--cwc-cobalt); cursor: pointer; white-space: nowrap;
  }
  .lnk:hover:not(:disabled) { color: var(--cwc-cobalt-2); }
  .lnk:disabled { color: var(--ink-4); cursor: default; }

  /* ── Actions ── */
  .plan-act { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; justify-content: flex-end; }
  .act {
    appearance: none;
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    min-height: 30px; padding: 5px 9px;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit; font-size: var(--t-label); font-weight: 600;
    cursor: pointer; white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .act:hover:not(:disabled) { color: var(--ink-0); border-color: var(--line-3); }
  .act:disabled { opacity: 0.5; cursor: default; }
  .act.ic { min-width: 30px; padding: 5px; }
  .act.go {
    background: var(--accent-solid); border-color: transparent; color: #fff;
    max-width: 100%;
  }
  .act.go:hover:not(:disabled) { background: var(--accent-solid-hover); color: #fff; }
  .act.go:active:not(:disabled) { background: var(--accent-solid-press); }
  .act-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .act.bad:hover:not(:disabled) { color: var(--negative); border-color: var(--line-3); }

  /* ── Delivered history — hairline rows, not a card ── */
  .plan-hist {
    margin: 2px 0 0; display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.5;
  }
  .plan-hist .hv { color: var(--ink-1); font-weight: 600; }
  .hist { list-style: none; margin: 4px 0 0; padding: 0; }
  .hist-row {
    display: grid; grid-template-columns: 6px minmax(0, auto) minmax(0, 1fr) auto;
    align-items: center; gap: 8px;
    padding: 5px 0;
    font-size: var(--t-label); color: var(--ink-3);
  }
  .hist-row + .hist-row { border-top: 1px solid var(--line); }
  .hist-d { white-space: nowrap; }
  .hist-s { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hist-m { color: var(--ink-2); font-weight: 600; white-space: nowrap; text-align: right; }
  .hist-more { padding: 5px 0 0; font-size: var(--t-xs); color: var(--ink-4); }

  .rec-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
  .re-line { margin: 0; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.55; }
  .re-line .num { color: var(--ink-0); font-weight: 600; }
  .re-line strong { font-weight: 600; color: var(--ink-0); }
  .re-sub { margin: 0; font-size: var(--t-label); color: var(--ink-3); line-height: 1.55; }
  .re-sub .num { color: var(--ink-1); font-weight: 600; }

  /* ── Mobile: one column, 44px targets ── */
  @media (max-width: 640px) {
    .plan { grid-template-columns: minmax(0, 1fr); gap: 10px; }
    .plan-act { justify-content: flex-start; gap: 6px; }
    .act { min-height: 44px; padding: 8px 12px; }
    .act.ic { min-width: 44px; padding: 8px; }
    .act.go { flex: 1 1 auto; }
    .ed-f { min-width: 0; flex: 1 1 132px; }
    .ed-f.ed-price, .ed-f.ed-date { width: auto; }
    .ed-f input, .ed-f select { min-height: 44px; }
    .lnk { min-height: 24px; }
  }
</style>
