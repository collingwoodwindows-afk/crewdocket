<script>
  // Online booking: a customer accepting a quote picks a day from the days
  // this business has room on (functions/booking-fns.js; rules in
  // functions/lib/booking.js). The pick is a request on the quote — the
  // office books it in one tap; nothing lands on the schedule by itself.
  import { store, isAdminView } from './store.svelte.js';
  import { saveSettings } from './settings.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';

  const WEEK = [['Sun', 0], ['Mon', 1], ['Tue', 2], ['Wed', 3], ['Thu', 4], ['Fri', 5], ['Sat', 6]];
  const NOTICE = [[0, 'Same day'], [1, 'A day'], [2, 'Two days'], [3, 'Three days'], [7, 'A week']];

  const b = $derived(store.settings?.booking || {});
  const enabled = $derived(b.enabled === true);
  const days = $derived(Array.isArray(b.days) && b.days.length ? b.days.map(Number) : [1, 2, 3, 4, 5, 6]);
  const perDay = $derived(Number(b.perDay) >= 1 ? Number(b.perDay) : 4);
  const notice = $derived(Number.isInteger(Number(b.noticeDays)) ? Number(b.noticeDays) : 1);
  const canEdit = $derived(isAdminView());
  let busy = $state(false);

  async function save(path, value, label) {
    if (busy || !canEdit) return;
    busy = true;
    try { await saveSettings([{ path, value, label }], { reason: 'Online booking' }); }
    catch (e) { toast.error(actionFailed('save that', e)); }
    finally { busy = false; }
  }
  function toggleDay(d) {
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort();
    if (!next.length) { toast.info('Keep at least one working day.'); return; }
    save('booking.days', next, 'Online booking · working days');
  }
  let perDayDraft = $state('');
  $effect(() => { perDayDraft = String(perDay); });
  function savePerDay() {
    const n = Math.round(Number(perDayDraft));
    if (!Number.isFinite(n) || n < 1 || n > 50) { perDayDraft = String(perDay); toast.info('Between 1 and 50 a day.'); return; }
    if (n !== perDay) save('booking.perDay', n, 'Online booking · jobs a day');
  }
</script>

<div class="bk">
  <label class="bk-switch">
    <input type="checkbox" role="switch" checked={enabled} disabled={!canEdit || busy} onchange={(e) => save('booking.enabled', e.currentTarget.checked, 'Online booking')} />
    <span><b>Let customers pick a day when they accept a quote</b>
      <small>They see only the days you have room on — never how busy you are. The day they pick shows on the quote; you book it with one tap.</small>
    </span>
  </label>

  {#if enabled}
    <div class="bk-row">
      <span class="bk-label">Days you work</span>
      <div class="bk-chips" role="group" aria-label="Days you work">
        {#each WEEK as [name, d] (d)}
          <button type="button" class="bk-chip" class:on={days.includes(d)} aria-pressed={days.includes(d)} disabled={!canEdit || busy} onclick={() => toggleDay(d)}>{name}</button>
        {/each}
      </div>
    </div>
    <div class="bk-row">
      <label class="bk-label" for="bk-perday">Jobs a day, at most</label>
      <input id="bk-perday" class="bk-in" type="text" inputmode="numeric" maxlength="2" bind:value={perDayDraft} disabled={!canEdit || busy}
        onblur={savePerDay} onkeydown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      <span class="bk-hint">A day with this many jobs booked stops being offered.</span>
    </div>
    <div class="bk-row">
      <span class="bk-label">Notice you need</span>
      <div class="bk-chips" role="radiogroup" aria-label="Notice you need">
        {#each NOTICE as [n, label] (n)}
          <button type="button" class="bk-chip" class:on={notice === n} role="radio" aria-checked={notice === n} disabled={!canEdit || busy}
            onclick={() => save('booking.noticeDays', n, 'Online booking · notice')}>{label}</button>
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  .bk { display: flex; flex-direction: column; gap: var(--s-4); }
  /* The same switch as every other on/off in Settings (Add tax by default):
     a checkbox here was the one tick-box on the page. Still a real checkbox
     underneath — role="switch", keyboard and label click for free — drawn
     as a track and knob, sitting at the end of its row. */
  .bk-switch { display: flex; gap: 16px; align-items: flex-start; justify-content: space-between; cursor: pointer; }
  .bk-switch input {
    order: 2;
    appearance: none;
    -webkit-appearance: none;
    position: relative;
    flex: none;
    width: 40px; height: 23px;
    margin: 0;
    border-radius: var(--r-pill);
    background: var(--bg-3);
    border: 1px solid var(--panel-line);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .bk-switch input::before {
    content: '';
    position: absolute;
    top: 2px; left: 2px;
    width: 17px; height: 17px;
    border-radius: 50%;
    background: var(--ink-3);
    transition: transform var(--d-norm) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .bk-switch input:checked { background: var(--accent-solid); border-color: var(--accent-solid); }
  .bk-switch input:checked::before { transform: translateX(17px); background: #fff; }
  .bk-switch input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .bk-switch input:disabled { opacity: 0.5; cursor: not-allowed; }
  @media (prefers-reduced-motion: reduce) { .bk-switch input, .bk-switch input::before { transition: none; } }
  .bk-switch span { display: grid; gap: 3px; }
  .bk-switch b { font-size: var(--t-sm); color: var(--ink-0); font-weight: 600; }
  .bk-switch small { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; max-width: 60ch; }
  .bk-row { display: grid; gap: 8px; }
  .bk-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .bk-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .bk-chip {
    appearance: none; font: inherit; font-size: var(--t-sm); font-weight: 600; min-height: 40px; min-width: 52px; padding: 0 12px;
    border-radius: var(--r-pill); border: 1px solid var(--line-2); background: transparent; color: var(--ink-2); cursor: pointer;
  }
  .bk-chip.on { background: color-mix(in srgb, var(--accent-solid) 14%, transparent); border-color: var(--accent-edge, var(--accent-solid)); color: var(--ink-0); }
  .bk-in { width: 72px; min-height: 40px; padding: 0 12px; font: inherit; font-size: 16px; border-radius: var(--r-md, 10px); border: 1px solid var(--line-2); background: var(--bg-3, rgba(15, 23, 42, 0.036)); color: var(--ink-0); }
  .bk-hint { font-size: var(--t-xs); color: var(--ink-3); }
</style>
