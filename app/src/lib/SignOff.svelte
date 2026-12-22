<script>
  // The customer's sign-off, on the crew's phone, when the job's done: their
  // name and signature under "The work is done to my satisfaction." It's kept
  // on the job and shows on the invoice they open — the answer to "was it
  // done?" before anyone has to ask.
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import SignaturePad from './SignaturePad.svelte';
  import { store, updateJob, viewerName, mintInvoiceShare } from './store.svelte.js';
  import { uploadSignoff } from './photos.js';
  import { fmtWhen } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { signoffRecord, SIGNOFF_STATEMENT } from './signoff.js';

  /** @type {{ job: any, client?: any }} */
  let { job, client = null } = $props();

  const signed = $derived(job?.signoff && job.signoff.name ? job.signoff : null);
  let open = $state(false);
  let name = $state('');
  let empty = $state(true);
  let busy = $state(false);
  let error = $state('');
  let pad = $state(null);

  function start() {
    name = String(client?.name || job?.clientName || '').trim();
    error = '';
    open = true;
  }
  async function save() {
    if (busy) return;
    if (name.trim().length < 2) { error = 'Their name, please.'; return; }
    if (empty) { error = 'A signature, please.'; return; }
    busy = true; error = '';
    try {
      const blob = await pad.toBlob();
      if (!blob) { error = 'A signature, please.'; return; }
      const up = await uploadSignoff(job.id, blob);
      const rec = signoffRecord({ name, at: new Date().toISOString(), by: viewerName(), ...up });
      await updateJob(job.id, { signoff: rec });
      // A bill already out for this job gets the sign-off on it too.
      const inv = (store.invoices || []).find((i) => i && i.jobId === job.id && i.shareId);
      if (inv) mintInvoiceShare(inv.num ?? inv.id).catch(() => {});
      open = false;
      toast.success(`Signed off by ${rec.name}`);
    } catch (e) {
      error = actionFailed('save the sign-off', e);
    } finally {
      busy = false;
    }
  }
</script>

{#if signed}
  <section class="so" aria-label="Customer sign-off">
    <p class="so-line"><Icon name="check-circle" size={14} /><span>Signed off by <b>{signed.name}</b> · {fmtWhen(signed.at)}</span></p>
    {#if signed.url}<img class="so-sig" src={signed.url} alt="{signed.name}'s signature" />{/if}
    <button type="button" class="so-redo" onclick={start}>Sign again</button>
  </section>
{:else}
  <button type="button" class="so-open" onclick={start}><Icon name="edit" size={13} /> Get their sign-off</button>
{/if}

<Modal bind:open title="Sign-off" size="sm" onclose={() => { if (!busy) open = false; }}>
  {#snippet children()}
    <div class="so-sheet">
      <p class="so-statement">{SIGNOFF_STATEMENT}</p>
      <label class="so-label" for="so-name">Name</label>
      <input id="so-name" class="so-input" type="text" autocomplete="name" bind:value={name} maxlength="80" />
      <SignaturePad bind:this={pad} bind:empty label="Sign here" />
      <div class="so-row">
        <button type="button" class="so-clear" onclick={() => pad?.clear()} disabled={busy || empty}>Clear</button>
        <span class="so-note">Hand the phone over — it saves to this job and shows on their invoice.</span>
      </div>
      {#if error}<p class="so-err" role="alert">{error}</p>{/if}
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="so-foot">
      <Button variant="ghost" onclick={() => (open = false)} disabled={busy}>{#snippet children()}Cancel{/snippet}</Button>
      <Button onclick={save} loading={busy} disabled={empty || name.trim().length < 2}>{#snippet children()}Save sign-off{/snippet}</Button>
    </div>
  {/snippet}
</Modal>

<style>
  .so { display: flex; flex-direction: column; gap: 8px; padding: var(--s-3); margin: 0 0 var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .so-line { margin: 0; display: flex; gap: 8px; align-items: center; font-size: var(--t-sm); color: var(--ink-1); }
  .so-line b { color: var(--ink-0); font-weight: 600; }
  .so-sig { max-width: 220px; max-height: 80px; background: #fff; border-radius: var(--r-lg); padding: 6px 10px; align-self: flex-start; }
  .so-open { appearance: none; background: none; border: 0; padding: 6px 0; margin: 0 0 var(--s-3); font: inherit; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; min-height: 36px; }
  .so-open:hover { color: var(--ink-0); }
  .so-redo { appearance: none; background: none; border: 0; padding: 4px 0; font: inherit; font-size: var(--t-xs); color: var(--ink-3); cursor: pointer; align-self: flex-start; min-height: 32px; }
  .so-redo:hover { color: var(--ink-1); }
  .so-sheet { display: flex; flex-direction: column; gap: 10px; }
  .so-statement { margin: 0; font-size: var(--t-md, 16px); color: var(--ink-0); line-height: 1.45; }
  .so-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .so-input { min-height: 44px; padding: 0 12px; font: inherit; font-size: 16px; color: var(--ink-0); background: var(--bg-0); border: 1px solid var(--line-2); border-radius: var(--r-sm); }
  .so-input:focus { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .so-row { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
  .so-clear { appearance: none; background: none; border: 0; padding: 4px 0; font: inherit; font-size: var(--t-sm); color: var(--cwc-cobalt-2); cursor: pointer; }
  .so-clear:disabled { color: var(--ink-4, var(--ink-3)); cursor: default; }
  .so-note { font-size: var(--t-xs); color: var(--ink-3); }
  .so-err { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  .so-foot { display: flex; justify-content: flex-end; gap: 8px; width: 100%; }
</style>
