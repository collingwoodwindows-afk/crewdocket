<script>
  // Review sheet behind Schedule's "still to confirm / no crew" note: tick
  // jobs, then confirm them or put someone on them in one go (with Undo).
  // The old Jobs page had this as a bulk bar; the new design had no way to do
  // it short of asking the assistant.
  import { store, bulkUpdateJobs, bulkPatchJobs } from './store.svelte.js';
  import { money } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { openJob } from './drills.svelte.js';
  import Modal from './Modal.svelte';

  /** jobs: the list to review (Schedule passes the week's open ones). */
  let { open = $bindable(false), jobs = [] } = $props();

  let picked = $state(new Set());
  let busy = $state('');
  let who = $state('');

  $effect(() => { if (open) { picked = new Set(jobs.map((j) => j.id)); who = ''; } });

  const crew = $derived.by(() => {
    const s = new Set();
    for (const r of [...(store.cleaners || []), ...(store.crewRoster || [])]) { const n = String(r?.name || '').trim(); if (n) s.add(n); }
    return [...s].sort((a, b) => a.localeCompare(b));
  });
  const nameOf = (j) => (store.clients || []).find((c) => c.id === j.clientId)?.name || j.clientName || 'Client';
  const ids = $derived(jobs.filter((j) => picked.has(j.id)).map((j) => j.id));
  const day = (d) => { try { return new Date(d + 'T12:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' }); } catch { return d; } };

  function toggle(id) { const s = new Set(picked); s.has(id) ? s.delete(id) : s.add(id); picked = s; }
  function all(on) { picked = new Set(on ? jobs.map((j) => j.id) : []); }

  const snap = (list, field) => list.map((id) => { const j = store.jobs.find((x) => String(x.id) === String(id)); return { id, fields: { [field]: j?.[field] ?? '' } }; });

  async function run(kind) {
    if (!ids.length || busy) return;
    const list = [...ids];
    busy = kind;
    try {
      if (kind === 'confirm') {
        const prev = snap(list, 'status');
        const n = await bulkUpdateJobs(list, { status: 'confirmed' });
        toast.undo(`Confirmed ${n} ${n === 1 ? 'job' : 'jobs'}`, () => bulkPatchJobs(prev), { undoVerb: 'put those back' });
      } else {
        if (!who) { toast.info('Pick who'); return; }
        const prev = snap(list, 'cleaner');
        const n = await bulkUpdateJobs(list, { cleaner: who });
        toast.undo(`${who} is on ${n} ${n === 1 ? 'job' : 'jobs'}`, () => bulkPatchJobs(prev), { undoVerb: 'put those back' });
      }
      open = false;
    } catch (e) {
      toast.error(actionFailed(kind === 'confirm' ? 'confirm those jobs' : 'assign those jobs', e));
    } finally { busy = ''; }
  }
</script>

<Modal bind:open title="Review this week" size="lg">
  {#if !jobs.length}
    <p class="jr-empty">Everything this week is confirmed and crewed.</p>
  {:else}
    <div class="jr-top">
      <span>{ids.length} of {jobs.length} picked</span>
      <button type="button" class="jr-link" onclick={() => all(ids.length !== jobs.length)}>{ids.length === jobs.length ? 'Pick none' : 'Pick all'}</button>
    </div>
    <ul class="jr-list">
      {#each jobs as j (j.id)}
        <li class="jr-row" class:off={!picked.has(j.id)}>
          <label class="jr-tick"><input type="checkbox" checked={picked.has(j.id)} onchange={() => toggle(j.id)} aria-label="Pick {nameOf(j)}" /></label>
          <button type="button" class="jr-what" onclick={() => { open = false; setTimeout(() => openJob(j.id), 350); }}>
            <b>{nameOf(j)}</b>
            <small>{day(String(j.date).slice(0, 10))}{j.time ? ' · ' + j.time : ''} · {money(Number(j.total) || 0)}</small>
          </button>
          <span class="jr-tags">
            {#if j.status !== 'confirmed'}<em class="t-warn">Not confirmed</em>{/if}
            {#if !String(j.cleaner || '').trim()}<em class="t-warn">No crew</em>{:else}<em>{j.cleaner}</em>{/if}
          </span>
        </li>
      {/each}
    </ul>
    <div class="jr-acts">
      <button type="button" class="jr-btn p" disabled={!ids.length || !!busy} onclick={() => run('confirm')}>{busy === 'confirm' ? 'Confirming…' : `Mark ${ids.length} confirmed`}</button>
      <div class="jr-assign">
        <select bind:value={who} aria-label="Crew member">
          <option value="">Put on…</option>
          {#each crew as n (n)}<option value={n}>{n}</option>{/each}
        </select>
        <button type="button" class="jr-btn" disabled={!ids.length || !who || !!busy} onclick={() => run('assign')}>{busy === 'assign' ? 'Assigning…' : 'Assign'}</button>
      </div>
    </div>
    <p class="jr-note">Confirming here marks them confirmed; it doesn't text anyone. To text tomorrow's clients, use Tomorrow.</p>
  {/if}
</Modal>

<style>
  .jr-empty { color: var(--v2-mute); margin: 8px 0; }
  .jr-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: var(--t-sm); color: var(--v2-mute); }
  .jr-link { all: unset; cursor: pointer; color: var(--v2-brand-ink, var(--accent-ink)); font-weight: 600; min-height: 36px; display: inline-flex; align-items: center; }
  .jr-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
  .jr-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 8px 12px; border: 1px solid var(--v2-line); border-radius: var(--r-lg); background: var(--v2-bg); }
  .jr-row.off { opacity: .55; }
  .jr-tick { display: grid; place-items: center; width: 32px; height: 40px; cursor: pointer; }
  .jr-tick input { width: 20px; height: 20px; accent-color: var(--v2-brand); }
  .jr-what { all: unset; cursor: pointer; display: grid; gap: 2px; min-width: 0; }
  .jr-what b { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .jr-what small { font-size: var(--t-label); color: var(--v2-mute); }
  .jr-tags { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
  .jr-tags em { font-style: normal; font-size: var(--t-label); color: var(--v2-mute); }
  .jr-tags em.t-warn { color: var(--v2-warn, var(--rust)); font-weight: 600; }
  .jr-acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
  .jr-assign { display: flex; gap: 8px; flex: 1; min-width: 220px; }
  .jr-assign select { flex: 1; min-height: 44px; border-radius: var(--r-lg); border: 1px solid var(--v2-line); background: var(--v2-bg); padding: 0 10px; font: inherit; color: var(--v2-ink); }
  .jr-btn { min-height: 44px; padding: 0 16px; border-radius: var(--r-lg); border: 1px solid var(--v2-line); background: var(--v2-bg); color: var(--v2-ink); font: inherit; font-weight: 600; cursor: pointer; }
  .jr-btn.p { background: var(--v2-brand); border-color: var(--v2-brand); color: #fff; }
  .jr-btn:disabled { opacity: .55; cursor: default; }
  .jr-note { margin: 12px 0 0; font-size: var(--t-label); color: var(--v2-mute); }
  @media (max-width: 560px) { .jr-acts > .jr-btn.p { flex: 1 1 100%; } }
</style>
