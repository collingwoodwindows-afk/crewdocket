<script>
  // How one person is paid — a share of each job, or by the hour — set right
  // where the owner is looking at them. Writes pay.cleanerPct.<key> or
  // pay.hourlyRate.<key> (owner-only settings, meta/private). Jobs already
  // done keep what they paid; the new basis applies from the next job done.

  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { saveSettings } from './settings.svelte.js';
  import { pctForCleaner, hourlyRateFor } from './pay.js';
  import { money } from './format.js';

  let { personKey = '', name = '', compact = false } = $props();

  const hourlyNow = $derived(personKey ? hourlyRateFor(personKey) : 0);
  const pctNow = $derived(personKey ? pctForCleaner(personKey) : 0);
  const first = $derived(String(name || personKey || 'them').split(/\s+/)[0]);

  let editing = $state(false);
  let basis = $state('share');
  let value = $state('');
  let saving = $state(false);
  let err = $state('');

  function start() {
    basis = hourlyNow > 0 ? 'hourly' : 'share';
    value = hourlyNow > 0 ? String(hourlyNow) : String(Math.round(pctNow * 1000) / 10);
    err = '';
    editing = true;
  }
  function pick(b) {
    if (b === basis) return;
    basis = b;
    value = b === 'hourly' ? (hourlyNow > 0 ? String(hourlyNow) : '') : String(Math.round(pctNow * 1000) / 10);
    err = '';
  }

  async function save() {
    const n = Number(String(value).replace(/[$%,\s]/g, ''));
    if (basis === 'hourly' && !(n > 0 && n <= 500)) { err = 'Enter an hourly rate between $1 and $500.'; return; }
    if (basis === 'share' && !(n >= 0 && n <= 100)) { err = 'Enter a share between 0% and 100%.'; return; }
    saving = true;
    try {
      const k = String(personKey).toLowerCase();
      await saveSettings(basis === 'hourly'
        ? [{ path: `pay.hourlyRate.${k}`, value: Math.round(n * 100) / 100 }]
        : [{ path: `pay.cleanerPct.${k}`, value: Math.round(n * 10) / 1000 }, { path: `pay.hourlyRate.${k}`, value: 0 }],
      { reason: `How ${first} is paid` });
      toast.success(basis === 'hourly'
        ? `${first}: ${money(n)} an hour from the next job done`
        : `${first}: ${Math.round(n * 10) / 10}% of each job from the next job done`);
      editing = false;
    } catch (e) {
      err = actionFailed('save how they are paid', e);
    } finally {
      saving = false;
    }
  }
</script>

<div class="pbe" class:compact>
  {#if !editing}
    <div class="pbe-now">
      <span class="pbe-label">Paid</span>
      <span class="pbe-value">{hourlyNow > 0 ? `${money(hourlyNow)} an hour` : `${Math.round(pctNow * 1000) / 10}% of each job`}</span>
      <button class="pbe-link" type="button" onclick={start}>Change</button>
    </div>
  {:else}
    <div class="pbe-edit" role="group" aria-label="How {first} is paid">
      <div class="pbe-seg" role="radiogroup" aria-label="Pay basis">
        <button type="button" role="radio" aria-checked={basis === 'share'} class:on={basis === 'share'} onclick={() => pick('share')}>Share of each job</button>
        <button type="button" role="radio" aria-checked={basis === 'hourly'} class:on={basis === 'hourly'} onclick={() => pick('hourly')}>By the hour</button>
      </div>
      <label class="pbe-field">
        {#if basis === 'hourly'}<span class="pbe-affix">$</span>{/if}
        <input class="pbe-in" type="text" inputmode="decimal" bind:value aria-label={basis === 'hourly' ? 'Dollars an hour' : 'Percent of each job'} />
        <span class="pbe-affix">{basis === 'hourly' ? '/ hr' : '%'}</span>
      </label>
      <p class="pbe-help">
        {basis === 'hourly'
          ? `Hours come from ${first}'s Start and Done taps, or the job's booked length. Finished jobs keep what they paid.`
          : `A share of each job's total, before tax. Finished jobs keep what they paid.`}
      </p>
      {#if err}<p class="pbe-err" role="alert">{err}</p>{/if}
      <div class="pbe-acts">
        <button class="pbe-btn pbe-primary" type="button" onclick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        <button class="pbe-btn" type="button" onclick={() => { editing = false; }} disabled={saving}>Cancel</button>
      </div>
    </div>
  {/if}
</div>

<style>
  .pbe { font-size: var(--t-sm); color: var(--ink-1); }
  .pbe-now { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  .pbe-label { font-size: var(--t-xs, 12px); color: var(--ink-3); text-transform: uppercase; letter-spacing: 0.06em; font-weight: 600; }
  .pbe-value { color: var(--ink-0); font-weight: 600; }
  .pbe-link { appearance: none; background: none; border: 0; padding: 4px 2px; min-height: 32px; font: inherit; color: var(--ink-2); text-decoration: underline; cursor: pointer; }
  .pbe-link:hover { color: var(--ink-0); }
  .pbe-edit { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--line-2); border-radius: var(--r-md); }
  .pbe-seg { display: inline-flex; border: 1px solid var(--line-2); border-radius: var(--r-md); overflow: hidden; align-self: flex-start; }
  .pbe-seg button { appearance: none; font: inherit; font-size: var(--t-sm); padding: 8px 12px; min-height: 40px; background: none; border: 0; color: var(--ink-2); cursor: pointer; }
  .pbe-seg button + button { border-left: 1px solid var(--line-2); }
  .pbe-seg button.on { background: rgba(255,255,255,0.06); color: var(--ink-0); font-weight: 600; }
  .pbe-field { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; border: 1px solid var(--line-2); border-radius: var(--r-md); padding: 0 10px; min-height: 44px; }
  .pbe-field:focus-within { border-color: var(--accent-solid); }
  .pbe-in { font: inherit; font-size: 16px; width: 7ch; background: none; border: 0; color: var(--ink-0); outline: none; font-variant-numeric: tabular-nums; }
  .pbe-affix { color: var(--ink-3); }
  .pbe-help { margin: 0; font-size: var(--t-xs, 12px); color: var(--ink-3); line-height: 1.5; }
  .pbe-err { margin: 0; font-size: var(--t-xs, 12px); color: var(--bad, #e5484d); }
  .pbe-acts { display: flex; gap: 8px; }
  .pbe-btn { appearance: none; font: inherit; font-size: var(--t-sm); font-weight: 600; min-height: 40px; padding: 8px 14px; border-radius: var(--r-md); border: 1px solid var(--line-2); background: rgba(255,255,255,0.04); color: var(--ink-1); cursor: pointer; }
  .pbe-primary { background: var(--accent-solid); border-color: transparent; color: #fff; }
  .pbe-primary:hover:not(:disabled) { background: var(--accent-solid-hover); }
  .pbe-btn:disabled { opacity: 0.6; cursor: default; }
</style>
