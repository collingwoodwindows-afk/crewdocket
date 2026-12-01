<script>
  // Log a spend — materials, fuel, the dump fee. Opened from the + menu
  // ("Log expense"), from a job sheet ("Add a cost", which ties it to that
  // job), and from Profit. One sheet so all three save the same shape.
  //   window.dispatchEvent(new CustomEvent('quickadd:expense', { detail: { jobId } }))
  import Modal from './Modal.svelte';
  import TextField from './TextField.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { store, canManage } from './store.svelte.js';
  import { createExpense, deleteExpense, restoreExpense } from './expenseWrites.js';
  import { EXPENSE_CATEGORIES, categoryLabel, parseAmount, expenseProblem, taxInside } from './expenses.js';
  import { taxLabel } from './business.js';
  import { hstRate } from './settings.svelte.js';
  import { moneyExact, todayISO, relativeDay, dayLabel } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed, callFunction } from './firestore.js';
  import { DEMO } from './demo.js';
  import { tradeKey } from './trades.js';

  // The note's example is something THIS trade buys — "20 bags of mulch"
  // read oddly to a window cleaner.
  const NOTE_EXAMPLE = {
    'window-cleaning': 'e.g. new squeegee rubbers',
    'pressure-washing': 'e.g. two jugs of sodium hypochlorite',
    'gutters': 'e.g. downspout elbows and screws',
    'landscaping': 'e.g. 20 bags of mulch',
    'snow-removal': 'e.g. a pallet of salt',
    'holiday-lighting': 'e.g. a spool of C9 wire',
    'painting': 'e.g. three gallons of exterior paint',
    'pools': 'e.g. a bucket of chlorine tabs',
    'property-maintenance': 'e.g. a box of deck screws'
  };
  const noteExample = NOTE_EXAMPLE[tradeKey()] || 'e.g. ladder rental';

  // Receipt scan (functions/ai-fns.js aiReceipt): offered only where AI is on.
  let scanOn = $state(false);
  let scanProbed = false;
  let scanning = $state(false);
  let scanNote = $state('');
  let scanEl = $state(null);
  async function probeScan() {
    if (scanProbed || DEMO) return;
    scanProbed = true;
    try { scanOn = (await callFunction('aiReceipt', { probe: true }))?.configured === true; } catch { scanOn = false; }
  }
  async function scanReceipt(e) {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file || scanning) return;
    scanning = true;
    scanNote = '';
    error = '';
    try {
      const { shrinkImage } = await import('./shrinkImage.js');
      const img = await shrinkImage(file);
      const r = await callFunction('aiReceipt', { image: { media_type: img.media_type, data: img.data } });
      if (!r?.isReceipt) { scanNote = 'That doesn\'t look like a receipt — fill it in by hand.'; return; }
      if (r.total != null) amount = r.total.toFixed(2);
      if (r.tax != null) taxAmt = r.tax.toFixed(2);
      if (r.date) date = r.date;
      if (r.category) category = r.category;
      if (r.note) note = r.note;
      const missed = [r.total == null && 'the total', r.date == null && 'the date'].filter(Boolean);
      scanNote = missed.length ? `Filled in what it could read — add ${missed.join(' and ')}, then log it.` : 'Filled in from the receipt — check it, then log it.';
    } catch (err) {
      const reason = err?.details?.reason;
      scanNote = reason === 'daily-cap' ? 'That\'s today\'s limit for receipt scans — fill it in by hand.' : (err?.message && !/internal|functions\/|^[a-z-]+$/i.test(err.message) ? err.message : 'Couldn\'t read that receipt — fill it in by hand.');
    } finally {
      scanning = false;
    }
  }

  let open = $state(false);
  let amount = $state('');
  let category = $state('materials');
  let note = $state('');
  let taxAmt = $state('');       // the tax printed on the receipt, optional
  let date = $state(todayISO());
  const rate = $derived(hstRate());
  const estimate = $derived(taxInside(parseAmount(amount), rate));
  let jobId = $state(null);
  let busy = $state(false);
  let error = $state('');

  const job = $derived(jobId == null ? null : (store.jobs || []).find((j) => String(j.id) === String(jobId)) || null);
  const jobClient = $derived(job ? (store.clients || []).find((c) => c.id === job.clientId) : null);

  $effect(() => {
    const onOpen = (e) => {
      if (!canManage()) return;
      amount = '';
      note = '';
      taxAmt = '';
      error = '';
      date = todayISO();
      jobId = e?.detail?.jobId ?? null;
      // A spend against a job is nearly always materials; from the + menu
      // the last pick is the better guess.
      category = jobId != null ? 'materials' : (category || 'materials');
      scanNote = '';
      open = true;
      probeScan();
    };
    window.addEventListener('quickadd:expense', onOpen);
    return () => window.removeEventListener('quickadd:expense', onOpen);
  });

  async function save(e) {
    e?.preventDefault?.();
    if (busy) return;
    const amt = parseAmount(amount);
    const problem = expenseProblem({ amount: amt, date, category });
    if (problem) { error = problem; return; }
    const t = taxAmt.trim() ? parseAmount(taxAmt) : 0;
    if (!Number.isFinite(t) || t < 0) { error = `Check the ${taxLabel()} amount.`; return; }
    if (t > amt) { error = `The ${taxLabel()} can't be more than what it cost.`; return; }
    busy = true;
    error = '';
    try {
      const rec = await createExpense({ amount: amt, category, note, date, jobId, tax: t });
      open = false;
      toast.success(`Logged ${moneyExact(rec.amount)} · ${categoryLabel(rec.category)}`, {
        actionLabel: 'Undo',
        action: async () => {
          const gone = await deleteExpense(rec.id);
          toast.info('Removed', { actionLabel: 'Put it back', action: () => restoreExpense(gone) });
        }
      });
    } catch (err) {
      error = err?.message && !/permission|network|fetch/i.test(err.message) ? err.message : actionFailed('log that expense', err);
    } finally {
      busy = false;
    }
  }
  function close() { if (!busy) open = false; }
</script>

<Modal bind:open title="Log an expense" size="sm" onclose={close}>
  {#snippet children()}
    <form class="xp" onsubmit={save} novalidate>
      {#if scanOn}
        <div class="xp-scan">
          <button type="button" class="xp-scan-btn" onclick={() => scanEl?.click()} disabled={scanning}>
            <Icon name="image" size={15} /> {scanning ? 'Reading the receipt…' : 'Scan a receipt'}
          </button>
          <input bind:this={scanEl} class="xp-scan-in" type="file" accept="image/jpeg,image/png,image/webp" onchange={scanReceipt} />
          {#if scanNote}<span class="xp-scan-note" role="status">{scanNote}</span>{/if}
        </div>
      {/if}
      <TextField label="What it cost" bind:value={amount} kind="money" placeholder="0.00" autofocus />

      <div class="xp-row">
        <span class="xp-label">What for</span>
        <div class="xp-cats" role="radiogroup" aria-label="What for">
          {#each EXPENSE_CATEGORIES as c (c.key)}
            <button type="button" class="xp-cat" class:on={category === c.key}
              role="radio" aria-checked={category === c.key}
              onclick={() => category = c.key}>{c.label}</button>
          {/each}
        </div>
      </div>

      <div class="xp-row">
        <TextField label="{taxLabel()} on the receipt (optional)" bind:value={taxAmt} kind="money" placeholder="0.00" />
        {#if estimate > 0 && !taxAmt}
          <button type="button" class="xp-est" onclick={() => (taxAmt = estimate.toFixed(2))}>
            Use {moneyExact(estimate)} — {Math.round(rate * 1000) / 10}% included in the price
          </button>
        {/if}
        <span class="xp-hint">The GST/HST on the receipt is claimed back on your return. (PST in BC, Saskatchewan and Manitoba isn't — leave it out.)</span>
      </div>

      <TextField label="Note (optional)" bind:value={note} placeholder={noteExample} />

      <div class="xp-row">
        <label class="xp-label" for="xp-date">Day</label>
        <div class="xp-date">
          <input id="xp-date" class="xp-date-in" type="date" bind:value={date} max={todayISO()} />
          <span class="xp-date-word">{relativeDay(date) || dayLabel(date)}</span>
        </div>
      </div>

      {#if job}
        <p class="xp-job">
          <Icon name="jobs" size={13} />
          <span>A cost of {jobClient?.name || job.clientName || 'this job'}'s {job.service || 'job'} · {relativeDay(job.date)} — it comes off that job's profit.</span>
          <button type="button" class="xp-unlink" onclick={() => jobId = null}>Not for this job</button>
        </p>
      {/if}

      {#if error}<p class="xp-error" role="alert">{error}</p>{/if}
    </form>
  {/snippet}
  {#snippet footer()}
    <div class="xp-foot">
      <Button variant="ghost" onclick={close} disabled={busy}>Cancel</Button>
      <Button onclick={save} loading={busy}>Log it</Button>
    </div>
  {/snippet}
</Modal>

<style>
  .xp { display: flex; flex-direction: column; gap: var(--s-4); }
  .xp-row { display: flex; flex-direction: column; gap: var(--s-2); }
  .xp-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .xp-cats { display: flex; flex-wrap: wrap; gap: var(--s-2); }
  .xp-cat {
    appearance: none; font: inherit; font-size: var(--t-sm); font-weight: 600;
    min-height: 40px; padding: 0 var(--s-3); border-radius: var(--r-pill);
    background: transparent; border: 1px solid var(--line-2); color: var(--ink-2); cursor: pointer;
  }
  .xp-cat.on { background: color-mix(in srgb, var(--accent) 14%, transparent); border-color: var(--accent-edge); color: var(--ink-0); }
  .xp-date { display: flex; align-items: center; gap: var(--s-3); }
  .xp-scan { display: flex; flex-direction: column; gap: 6px; }
  .xp-scan-btn {
    align-self: flex-start; appearance: none; display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 16px;
    font: inherit; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); cursor: pointer;
    border-radius: var(--r-md); border: 1px dashed var(--line-2); background: var(--bg-1);
  }
  .xp-scan-btn:hover { border-color: var(--ink-3); }
  .xp-scan-in { display: none; }
  .xp-scan-note { font-size: var(--t-xs); color: var(--ink-2); line-height: 1.45; }
  .xp-est {
    align-self: flex-start; appearance: none; font: inherit; font-size: var(--t-sm); font-weight: 600;
    min-height: 36px; padding: 0 var(--s-3); border-radius: var(--r-pill);
    background: transparent; border: 1px dashed var(--line-2); color: var(--ink-1); cursor: pointer;
  }
  .xp-hint { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.45; }
  .xp-date-in {
    font: inherit; font-size: 16px; min-height: 44px; padding: 0 var(--s-3);
    background: var(--bg-2); color: var(--ink-0); border: 1px solid var(--line-2); border-radius: var(--r-md);
    color-scheme: light;
  }
  .xp-date-word { font-size: var(--t-sm); color: var(--ink-3); }
  .xp-job {
    margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px;
    font-size: var(--t-sm); color: var(--ink-2); line-height: 1.45;
    padding: var(--s-3); border: 1px solid var(--line); border-radius: var(--r-md);
  }
  .xp-unlink { appearance: none; background: none; border: 0; padding: 0; font: inherit; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2); cursor: pointer; min-height: 32px; }
  .xp-error { margin: 0; font-size: var(--t-sm); color: var(--red); }
  .xp-foot { display: flex; justify-content: flex-end; gap: var(--s-2); width: 100%; }
  @media (max-width: 720px) { .xp-foot :global(.btn) { flex: 1 1 0; justify-content: center; } }
</style>
