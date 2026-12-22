<script>
  // Review sheet behind the two Crew radar panels:
  //   mode 'cleaner' → jobs with nobody on them; pick who did each one.
  //   mode 'cash'    → cash jobs with no collector; pick who has the cash.
  // One job at a time, on purpose. The old panel was a single button that
  // attributed ALL the cash to whoever was on the job; one stray tap moved
  // real money. Here nothing changes until a row is saved, and a cash row
  // asks first.
  import { store, updateJob, updateInvoice } from './store.svelte.js';
  import { orphanJobs, isJobDone, isJobPaid } from './pay.js';
  import { money } from './format.js';
  import { confirmMoney } from './moneyConfirm.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import Modal from './Modal.svelte';

  let { open = $bindable(false), mode = 'cleaner', worker = 'cleaner' } = $props();

  let picks = $state({});
  let busy = $state(null);
  let showAll = $state(false);

  const crew = $derived.by(() => {
    const s = new Set();
    for (const r of [...(store.cleaners || []), ...(store.crewRoster || [])]) {
      const n = String(r?.name || r?.label || r || '').trim();
      if (n) s.add(n);
    }
    return [...s].sort((a, b) => a.localeCompare(b));
  });

  const clientName = (j) => (store.clients || []).find((c) => c.id === j.clientId)?.name || j.clientName || 'Client';

  const rows = $derived.by(() => {
    const jobs = store.jobs || [];
    const list = mode === 'cash'
      ? jobs.filter((j) => String(j.payMethod || '').toLowerCase() === 'cash' && isJobDone(j) && isJobPaid(j)
          && String(j.cleaner || '').trim() && !String(j.cashCollector || '').trim())
      : orphanJobs(jobs);
    // Newest first: the recent ones are the ones you can still remember.
    return [...list].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  });
  const shown = $derived(showAll ? rows : rows.slice(0, 40));

  function pickFor(j) {
    if (j.id in picks) return picks[j.id];
    return mode === 'cash' ? (j.cleaner || '') : '';
  }

  async function save(j) {
    const who = String(pickFor(j) || '').trim();
    if (!who) { toast.info(mode === 'cash' ? 'Pick who has the cash' : 'Pick who did it'); return; }
    busy = j.id;
    try {
      if (mode === 'cash') {
        const sure = await confirmMoney({
          title: `${who} collected ${money(Number(j.total) || 0)}?`,
          body: `${clientName(j)}, ${j.date || 'no date'}. This comes off what you owe ${who}.`,
          confirmLabel: 'Yes, save it',
        });
        if (!sure) return;
        const collector = who === 'Me' ? (store.currentUser?.name || 'Owner') : who;
        await updateJob(j.id, { cashCollector: collector });
        const inv = (store.invoices || []).find((i) => String(i.jobId) === String(j.id));
        if (inv) await updateInvoice(inv.id, { cashCollector: collector });
        toast.success(`${who} collected ${money(Number(j.total) || 0)}`);
      } else {
        await updateJob(j.id, { cleaner: who });
        toast.success(`${clientName(j)} put on ${who}`);
      }
    } catch (e) {
      toast.error(actionFailed('save that', e));
    } finally {
      busy = null;
    }
  }
</script>

<Modal bind:open title={mode === 'cash' ? 'Who has the cash?' : `Jobs with no ${worker}`} size="lg">
  <p class="cr-lede">
    {#if mode === 'cash'}
      Cash jobs where nobody is marked as holding the money. Pick who has it, then Save. Nothing changes until you do.
    {:else}
      These jobs don't count toward anyone's pay. Pick who did each one, then Save.
    {/if}
  </p>
  {#if rows.length === 0}
    <p class="cr-empty">All sorted. Nothing left to review.</p>
  {:else}
    <ul class="cr-list">
      {#each shown as j (j.id)}
        <li class="cr-row">
          <div class="cr-what">
            <strong>{clientName(j)}</strong>
            <small>{j.date || 'No date'} · {money(Number(j.total) || 0)}{mode === 'cash' ? ' cash · ' + (j.cleaner || '') + ' on the job' : (isJobDone(j) ? ' · done' : '')}</small>
          </div>
          <select class="cr-pick" aria-label="Who" value={pickFor(j)} onchange={(e) => (picks[j.id] = e.currentTarget.value)}>
            <option value="">Pick…</option>
            {#if mode === 'cash'}<option value="Me">Me (owner)</option>{/if}
            {#each crew as n (n)}<option value={n}>{n}</option>{/each}
          </select>
          <button class="cr-save" type="button" disabled={busy === j.id} onclick={() => save(j)}>{busy === j.id ? 'Saving…' : 'Save'}</button>
        </li>
      {/each}
    </ul>
    {#if rows.length > shown.length}
      <button class="cr-more" type="button" onclick={() => (showAll = true)}>Show all {rows.length}</button>
    {/if}
  {/if}
</Modal>

<style>
  .cr-lede { margin: 0 0 14px; color: var(--ink-2); font-size: var(--t-sm, 14px); line-height: 1.5; }
  .cr-empty { margin: 8px 0; color: var(--ink-3); }
  .cr-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .cr-row { display: grid; grid-template-columns: 1fr auto auto; gap: 10px; align-items: center; padding: 10px 12px; border: 1px solid var(--line-1, #e2e8f0); border-radius: var(--r-lg); background: var(--bg-1, #fff); }
  .cr-what { display: grid; gap: 2px; min-width: 0; }
  .cr-what strong { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cr-what small { color: var(--ink-3); font-size: var(--t-label); }
  .cr-pick { min-height: 40px; border-radius: var(--r-lg); border: 1px solid var(--line-2, #cbd5e1); background: var(--bg-1, #fff); color: var(--ink-0); padding: 0 10px; font: inherit; font-size: 14px; }
  .cr-save { min-height: 40px; padding: 0 14px; border-radius: var(--r-lg); border: 0; background: var(--accent-solid, var(--accent)); color: #fff; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  .cr-save:disabled { opacity: 0.6; cursor: progress; }
  .cr-more { margin-top: 10px; background: none; border: 0; color: var(--accent-ink, var(--accent-ink)); font: inherit; font-weight: 600; cursor: pointer; }
  @media (max-width: 560px) {
    .cr-row { grid-template-columns: 1fr auto; }
    .cr-what { grid-column: 1 / -1; }
  }
</style>
