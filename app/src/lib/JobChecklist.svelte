<script>
  // The job's checklist: the service's steps (from the price book), ticked
  // off on the job by whoever is there. The crew sees and ticks; the owner can
  // also write the steps right here — saved to the service, so every job of it
  // carries them from then on. checklist.js holds the rules, jobChecks.js the
  // writes.
  import { store, isAdminView } from './store.svelte.js';
  import { jobChecklist, MAX_STEPS } from './checklist.js';
  import { setJobStep, saveServiceSteps } from './jobChecks.js';
  import { actionFailed } from './firestore.js';
  import { toast } from './toast.svelte.js';
  import { haptic, HAPTIC } from './haptics.js';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';

  let { job } = $props();

  const catalog = $derived(store.settings?.pricing?.catalog || {});
  const list = $derived(jobChecklist(job, catalog));
  // Steps are written per service; a job that combines several shows them
  // all, but the editor needs exactly one service to save to.
  const oneService = $derived(list.services.length === 1 ? list.services[0] : null);
  const canWrite = $derived(isAdminView() && !!oneService);

  // Ticks show the instant they're tapped; the write catches up.
  let pending = $state({});   // key → true/false while a write is out
  const isOn = (s) => (s.key in pending ? pending[s.key] : s.done);

  async function toggle(s) {
    const next = !isOn(s);
    pending = { ...pending, [s.key]: next };
    haptic(HAPTIC.cross);
    try {
      await setJobStep(job.id, s.key, next);
    } catch (e) {
      toast.error(actionFailed(next ? 'tick that step' : 'untick that step', e));
    } finally {
      const { [s.key]: _, ...rest } = pending;
      pending = rest;
    }
  }

  let editing = $state(false);
  let draft = $state('');
  let saving = $state(false);
  function startEdit() {
    draft = (oneService?.steps || []).join('\n');
    editing = true;
  }
  async function save() {
    if (!oneService || saving) return;
    saving = true;
    try {
      const steps = await saveServiceSteps(oneService.key, draft.split('\n'), oneService.label);
      toast.success(steps.length ? `Checklist saved for every ${oneService.label} job` : 'Checklist removed');
      editing = false;
    } catch (e) {
      toast.error(actionFailed('save the checklist', e));
    } finally { saving = false; }
  }

  const doneWhen = (s) => {
    if (!s.at) return '';
    const d = new Date(s.at);
    if (Number.isNaN(d.getTime())) return s.by;
    const t = d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
    return [s.by, t].filter(Boolean).join(' · ');
  };
</script>

{#if list.total > 0 || canWrite}
  <section class="ck" aria-labelledby="ck-h-{job.id}">
    <header class="ck-head">
      <h4 id="ck-h-{job.id}">Checklist</h4>
      {#if list.total > 0 && !editing}
        <span class="ck-count num" class:all={list.done === list.total}>{list.steps.filter(isOn).length} of {list.total}</span>
      {/if}
      {#if canWrite && !editing}
        <button class="ck-edit" type="button" onclick={startEdit}>{list.total ? 'Edit steps' : `Add steps for ${oneService.label}`}</button>
      {/if}
    </header>

    {#if editing}
      <p class="ck-hint">One step per line, up to {MAX_STEPS}. Saved to {oneService.label} in your price book, so every {oneService.label} job shows them.</p>
      <textarea class="ck-text" rows="5" bind:value={draft} aria-label="Checklist steps, one per line"
        placeholder={'Trim the edges\nBlow off the driveway\nClose the gate'}></textarea>
      <div class="ck-acts">
        <Button variant="ghost" size="sm" onclick={() => (editing = false)}>{#snippet children()}Cancel{/snippet}</Button>
        <Button variant="primary" size="sm" loading={saving} onclick={save}>{#snippet children()}Save checklist{/snippet}</Button>
      </div>
    {:else if list.total > 0}
      <ul class="ck-list">
        {#each list.steps as s (s.key)}
          <li>
            <button type="button" class="ck-row" role="checkbox" aria-checked={isOn(s)} class:on={isOn(s)} onclick={() => toggle(s)}>
              <span class="ck-box" aria-hidden="true">{#if isOn(s)}<Icon name="check" size={13} />{/if}</span>
              <span class="ck-text-line">
                <span class="ck-step">{s.text}</span>
                {#if s.done && s.at && !(s.key in pending)}<small>{doneWhen(s)}</small>{/if}
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style>
  .ck { display: flex; flex-direction: column; gap: 8px; padding-bottom: var(--s-4, 16px); }
  /* Same label as the Photos strip under it: a quiet section name, not a headline. */
  .ck-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; padding-bottom: var(--s-2, 8px); border-bottom: 1px solid var(--line); }
  .ck-head h4 { margin: 0; font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0; }
  .ck-count { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  .ck-count.all { color: var(--green, var(--stamp-green)); }
  .ck-edit {
    margin-left: auto; appearance: none; background: none; border: 0; padding: 6px 0; min-height: 32px;
    font: inherit; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2, #5e9bff); cursor: pointer;
  }
  .ck-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: var(--r-lg); overflow: hidden; }
  .ck-list li + li { border-top: 1px solid var(--line); }
  .ck-row {
    appearance: none; width: 100%; display: flex; align-items: center; gap: 12px; min-height: 48px; padding: 10px 14px;
    background: none; border: 0; color: var(--ink-1); font: inherit; font-size: var(--t-sm); text-align: left; cursor: pointer;
  }
  .ck-row:hover { background: rgba(15, 23, 42, 0.036); }
  .ck-box {
    width: 22px; height: 22px; flex-shrink: 0; border-radius: var(--r-lg); border: 1.5px solid var(--line-3, var(--line-2));
    display: grid; place-items: center; color: #fff; transition: background var(--d-fast, 120ms), border-color var(--d-fast, 120ms);
  }
  .ck-row.on .ck-box { background: var(--green, var(--stamp-green)); border-color: transparent; }
  .ck-text-line { display: grid; gap: 1px; min-width: 0; }
  .ck-step { overflow-wrap: anywhere; }
  .ck-row.on .ck-step { color: var(--ink-2); text-decoration: line-through; text-decoration-color: var(--ink-4, var(--ink-3)); }
  .ck-text-line small { font-size: var(--t-xs); color: var(--ink-3); }
  .ck-hint { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }
  .ck-text {
    width: 100%; box-sizing: border-box; resize: vertical; min-height: 120px; padding: 10px 12px;
    background: var(--bg-3, rgba(15, 23, 42, 0.036)); border: 1px solid var(--line-2); border-radius: var(--r-md, 10px);
    color: var(--ink-0); font: inherit; font-size: 16px; line-height: 1.5;
  }
  .ck-text:focus { outline: none; border-color: var(--cobalt, var(--accent)); }
  .ck-acts { display: flex; justify-content: flex-end; gap: 8px; }
</style>
