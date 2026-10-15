<script>
  // WeekStrip — the Dashboard's one day picker: the next 14 days, each tile
  // carrying what is booked AND what the sky is doing.
  //
  // THIS USED TO BE TWO STRIPS. The day picker sat directly above a separate
  // seven-tile WeatherStrip covering the same seven days, so the top of a
  // phone's schedule was two rows of day tiles in a row — Sun 13 / Mon 14 /
  // Tue 15 twice, one row for jobs and one for weather, each its own tap
  // target doing the same thing (pick that day). The forecast now rides the
  // tile it belongs to: an icon and the high on every forecast day, a 6px dot
  // in the corner only when the day is worth a second look (fair or poor for
  // exterior work — G3: a dot marks an exception, so a clear day carries
  // none), and ONE sentence under the strip that speaks for whichever day is
  // picked. Days past the 7-day forecast hold the row's height empty.
  //
  // Data: weather.svelte.js (open-meteo). Silent when the forecast can't load,
  // exactly as the old strip was — no icon, no dot, no sentence.
  import { onMount } from 'svelte';
  import { money, compactNum, todayISO } from './format.js';
  import { weather, loadWeather } from './weather.svelte.js';
  import JobDots from './JobDots.svelte';
  import Icon from './Icon.svelte';
  import { canManage } from './store.svelte.js';

  // `selected` is bindable so the page can move the strip too — the
  // Dashboard's "Next up Tuesday" line picks Tuesday here as well as below.
  let { jobs = [], onSelect = null, selected = $bindable(todayISO()) } = $props();


  onMount(() => {
    loadWeather();
    // A PWA left open overnight wakes up holding yesterday's forecast.
    // loadWeather() no-ops unless the cache aged out or the local day rolled
    // over, so this costs nothing on a normal tab switch.
    const onWake = () => { if (!document.hidden) loadWeather(); };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  });

  // date → forecast day, only while the forecast is one we stand behind.
  const wxByDate = $derived.by(() => {
    const m = new Map();
    if (weather.status !== 'ready') return m;
    for (const d of weather.days) m.set(d.date, d);
    return m;
  });

  // Build a 14-day strip starting today. $derived.by so the result is
  // cached — one pass over jobs (date → {count,total}) instead of 14 scans.
  // Re-reads weather.fetchedAt so "today" follows the day across midnight
  // when a PWA left open overnight refreshes its forecast.
  const days = $derived.by(() => {
    void weather.fetchedAt;
    const today = new Date(todayISO() + 'T12:00:00');
    const byDate = new Map();
    for (const j of jobs) {
      if (!j.date) continue;
      let b = byDate.get(j.date);
      if (!b) byDate.set(j.date, b = { count: 0, total: 0 });
      b.count += 1;
      b.total += Number(j.total) || 0;
    }
    const out = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() + i);
      const iso = d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0');
      const b = byDate.get(iso);
      out.push({
        iso,
        dow: d.toLocaleDateString('en-CA', { weekday: 'short' }),
        dom: d.getDate(),
        count: b?.count || 0,
        total: b?.total || 0,
        isToday: i === 0,
        isWeekend: d.getDay() === 0 || d.getDay() === 6
      });
    }
    return out;
  });

  function sentence(s) { return s ? s[0].toUpperCase() + s.slice(1) : ''; }
  function dowOf(iso) {
    return new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short' });
  }

  // The numbers behind a rating, only when they ARE the reason. rateDay()
  // also downgrades on precipitation PROBABILITY — 0.0mm on the ground and a
  // 70% chance of it — and "0mm" printed as the reason for "showers possible"
  // reads as its opposite, so those days keep the sentence alone.
  function wxNumbers(w) {
    if (!w || w.rating === 'good') return '';
    if (w.precip >= 0.5) return `${w.precip}mm, wind ${w.wind}km/h`;
    if (w.wind >= 28) return `wind ${w.wind}km/h`;
    return '';
  }

  // The one line under the strip. With today picked it plans the week (the
  // next poor day is what Sam needs: "Rain likely Tue — plan interiors");
  // with another forecast day picked it speaks for that day.
  //
  // (Carried from WeatherStrip, and so is its fix: the week read used to say
  // "Clear week" over seven amber days, because it only ever looked for a
  // POOR day. It counts the actually-clear days now.)
  const wxLine = $derived.by(() => {
    const list = weather.status === 'ready' ? weather.days : [];
    if (!list.length) return null;
    const picked = wxByDate.get(selected);
    if (picked && selected !== list[0].date) {
      const nums = wxNumbers(picked);
      return {
        rate: picked.rating,
        date: picked.date,
        text: `${dowOf(picked.date)} · ${sentence(picked.why)}`
          + (nums ? ` · ${nums}` : '')
          + (picked.rating === 'poor' ? ' — plan interiors' : '')
      };
    }
    if (!picked && selected !== todayISO()) {
      return { rate: null, text: `No forecast yet for ${dowOf(selected)} — it covers the next ${list.length} days` };
    }
    const bad = list.find(d => d.rating === 'poor');
    if (bad) {
      const when = bad.date === list[0].date ? 'today' : dowOf(bad.date);
      return { rate: 'poor', date: bad.date, text: `${sentence(bad.why)} ${when} — plan interiors` };
    }
    const good = list.filter(d => d.rating === 'good').length;
    if (good === list.length) return { rate: 'good', text: 'Clear week — good for exteriors' };
    const fair = list.find(d => d.rating === 'fair');
    const fairWhen = fair.date === list[0].date ? 'today' : dowOf(fair.date);
    if (good === 0) return { rate: 'fair', text: `No clear day this week — ${fair.why} throughout` };
    return { rate: 'fair', text: `${good} clear day${good === 1 ? '' : 's'} — ${fair.why} ${fairWhen}` };
  });

  // A bad day with work on it gets the way out: move the day.
  const toMove = $derived.by(() => {
    if (wxLine?.rate !== 'poor' || !wxLine.date || !canManage()) return 0;
    return jobs.filter((j) => j && j.date === wxLine.date && !j.completedAt && !j.contractorId
      && !/^(done|completed|cancell?ed|skipped)$/i.test(String(j.status || ''))).length;
  });
  const moveDay = () => window.dispatchEvent(new CustomEvent('moveday:open', { detail: { date: wxLine.date } }));

  // The cell is a button with no sentence in it: day, number, forecast and
  // dollars are separate glyph runs. One spoken label carries the reading.
  function cellLabel(d, w) {
    const load = d.count === 0
      ? 'nothing booked'
      : d.count + ' job' + (d.count === 1 ? '' : 's') + (canManage() ? ', ' + money(d.total) : '');
    const sky = w
      ? `, ${w.label}${w.tmax == null ? '' : ' ' + w.tmax + '°'}, ${w.why}`
      : '';
    return d.dow + ' ' + d.dom + (d.isToday ? ' (today)' : '') + ', ' + load + sky;
  }
  function cellTitle(w) {
    if (!w) return undefined;
    return [w.label, w.tmax == null ? '' : w.tmax + '°', w.precip + 'mm', 'wind ' + w.wind + 'km/h']
      .filter(Boolean).join(' · ') + ' — ' + w.why;
  }

  function pick(iso) {
    selected = iso;
    if (onSelect) onSelect(iso);
  }
</script>

<div class="week">
  <div class="strip" role="group" aria-label="Pick a day, next 14 days">
    {#each days as d (d.iso)}
      {@const w = wxByDate.get(d.iso)}
      <button
        class="cell"
        class:today={d.isToday}
        class:selected={selected === d.iso}
        class:weekend={d.isWeekend}
        data-rate={w && w.rating !== 'good' ? w.rating : null}
        type="button"
        aria-pressed={selected === d.iso}
        aria-label={cellLabel(d, w)}
        title={cellTitle(w)}
        onclick={() => pick(d.iso)}
      >
        <span class="cell-dow" aria-hidden="true">{d.dow}</span>
        <span class="cell-dom" aria-hidden="true">{d.dom}</span>
        <span class="cell-wx" aria-hidden="true">
          {#if w}<Icon name={w.icon} size={13} /><span class="cell-temp">{w.tmax == null ? '—' : w.tmax + '°'}</span>{/if}
        </span>
        <JobDots count={d.count} />
        {#if d.count > 0}
          <!-- The office sees the day's takings; the crew, how many jobs. -->
          <span class="cell-total num" aria-hidden="true">{canManage() ? '$' + compactNum(d.total) : d.count + (d.count === 1 ? ' job' : ' jobs')}</span>
        {:else}
          <span class="cell-empty" aria-hidden="true">open</span>
        {/if}
      </button>
    {/each}
  </div>
  {#if wxLine}
    <p class="wx-line" role="status">
      <span class="wx-dot" data-rate={wxLine.rate} aria-hidden="true"></span>
      <span class="wx-text">{wxLine.text}</span>
      {#if toMove}
        <button type="button" class="wx-move" onclick={moveDay}>Move {toMove === 1 ? 'the job' : `the ${toMove} jobs`}</button>
      {/if}
    </p>
  {/if}
</div>

<style>
  .week { display: flex; flex-direction: column; min-width: 0; }
  /* Unboxed: the cells sit directly on the schedule panel. */
  .strip {
    display: grid;
    grid-template-columns: repeat(14, minmax(0, 1fr));
    gap: var(--s-2);
    padding: 0 0 var(--s-2);
  }
  .cell {
    appearance: none;
    background: transparent;
    color: inherit;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    padding: var(--s-2) 4px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    cursor: pointer;
    min-width: 0;
    transition:
      background var(--d-norm) var(--ease-out),
      border-color var(--d-norm) var(--ease-out);
    position: relative;
  }
  /* Gated: on a touch screen :hover latches on the last cell tapped. And no
     lift — fourteen cells read along one baseline. */
  @media (hover: hover) {
    .cell:hover {
      background: var(--fill-hover);
      border-color: var(--line-2);
    }
  }
  /* Today is a quiet fill; the PICKED day is the one with the edge. Both
     used to carry a cobalt edge, so with today picked there were two
     indistinguishable states and with another day picked, two lit tiles. */
  .cell.today { background: var(--fill-rest); }
  .cell.selected {
    border-color: var(--accent-edge);
    background: var(--accent-fill);
  }
  .cell.weekend .cell-dow { color: var(--ink-3); }

  /* The forecast exception: one 6px dot in the tile's corner. */
  .cell[data-rate]::after {
    content: '';
    position: absolute; top: 6px; right: 6px;
    width: 6px; height: 6px; border-radius: 50%;
  }
  .cell[data-rate="fair"]::after { background: var(--amber); }
  .cell[data-rate="poor"]::after { background: var(--red); }

  .cell-dow {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
  }
  .cell.selected .cell-dow { color: var(--ink-0); }

  .cell-dom {
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.1;
    color: var(--ink-0);
  }

  /* Holds its height on days past the forecast, so the dots and figures of
     all fourteen tiles stay on one line. */
  .cell-wx {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-height: 16px;
    color: var(--ink-2);
  }
  .cell-wx :global(svg) { flex: none; }
  .cell-temp {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    line-height: 1;
  }

  /* The bar is gone: a day's load is one dot per job (lib/JobDots.svelte). */
  .cell-total {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .cell-empty {
    font-size: var(--t-xs);
    color: var(--ink-4);
    font-weight: 500;
    line-height: 1.1;
  }

  .wx-line {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 0;
    padding: var(--s-1) 2px var(--s-3);
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
    min-width: 0;
  }
  .wx-dot {
    flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4);
    transform: translateY(-1px);
  }
  .wx-dot[data-rate="good"] { background: var(--green); }
  .wx-dot[data-rate="fair"] { background: var(--amber); }
  .wx-dot[data-rate="poor"] { background: var(--red); }
  .wx-text { min-width: 0; }
  .wx-move {
    appearance: none; background: none; border: 0; padding: 0; margin-left: auto; flex: none;
    font: inherit; font-weight: 600; color: var(--cwc-cobalt-2); cursor: pointer; white-space: nowrap;
  }
  .wx-move:hover { text-decoration: underline; }

  @media (max-width: 720px) {
    /* On phones the strip scrolls: each cell holds a comfortable 56px instead
       of crushing fourteen into ~24px. Snap keeps day boundaries crisp. */
    .strip {
      grid-template-columns: repeat(14, 56px);
      overflow-x: auto;
      scroll-snap-type: x mandatory;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      /* Trailing scroll extent equal to the fade, so the last day is not
         ghosted at maximum scroll. */
      padding: 0 24px var(--s-2) 0;
      gap: 4px;
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      scrollbar-width: none;
    }
    .strip::-webkit-scrollbar { display: none; }
    .strip .cell { scroll-snap-align: start; min-height: 44px; }
    .cell-dom { font-size: var(--t-base); }
  }
</style>
