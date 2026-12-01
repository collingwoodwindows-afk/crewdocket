<script>
  // E-transfers: paste the Interac notification emails, match each deposit to
  // an open invoice by amount and name, mark paid in one tap. Moved from the
  // old Invoices page into a sheet the v2 Money screen opens.
  import { store, markInvoicePaid } from './store.svelte.js';
  import { isInvoicePaid, documentHstRate } from './pay.js';
  import { parseDeposits, matchDeposits, AUTO_SAFE } from './etransferMatch.js';
  import { invoiceDue, money, moneyExact, moneyCents } from './format.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';

  let { open = $bindable(false) } = $props();
  const nameOf = (inv) => {
    const c = (store.clients || []).find((x) => x.id === inv.clientId);
    const job = inv.jobId ? (store.jobs || []).find((j) => j.id === inv.jobId) : null;
    const jc = job?.clientId ? (store.clients || []).find((x) => x.id === job.clientId) : null;
    return c?.name || jc?.name || inv.clientName || inv.to || 'Client #' + (inv.clientId ?? '?');
  };
  const invDue = (i) => invoiceDue(i, documentHstRate(i));
  let etBlob = $state('');
  let etBusy = $state(false);
  let etDone = $state(new Set());

  // The shape matchDeposits wants: one open invoice, with the figure THIS
  // page bills at (invDue) and the client's name resolved through the book,
  // because an Interac email carries a person's name and never an invoice id.
  //
  // AN INVOICE SETTLED FROM THIS SHEET STAYS IN THE POOL. It is no longer
  // open, but dropping it would strip `match` off the very row that just
  // succeeded, and the row would flip from "Marked paid" back to a dash the
  // instant the write landed. It cannot be double-claimed: matchDeposits
  // consumes an invoice once, and the same inputs produce the same pairing.
  const etOpenInvoices = $derived(
    store.invoices
      .filter(i => !isInvoicePaid(i) || etDone.has(i.id))
      .map(i => ({
        id: i.id,
        num: i.num ?? i.id,
        date: i.date || '',
        clientId: i.clientId,
        amount: invDue(i),
        clientName: nameOf(i)
      }))
  );
  const etRows = $derived.by(() => {
    const blob = etBlob.trim();
    if (!blob) return [];
    return matchDeposits(parseDeposits(blob), etOpenInvoices);
  });
  const etSafe = $derived(etRows.filter(r => r.confidence === AUTO_SAFE && r.match && !etDone.has(r.match.id)));

  async function etMarkPaid(row) {
    if (etBusy || !row?.match) return;
    etBusy = true;
    try {
      if ((await markInvoicePaid(row.match.id, 'etransfer')) === false) return;
      etDone = new Set(etDone).add(row.match.id);
      toast.success('Invoice #' + row.match.num + ' marked paid by e-transfer');
    } catch (e) {
      toast.error(actionFailed('mark invoice #' + row.match.num + ' paid', e));
    } finally { etBusy = false; }
  }
  async function etApplyAllSafe() {
    if (etBusy) return;
    const rows = etSafe;
    if (rows.length === 0) return;
    const { confirmMoney } = await import('../lib/moneyConfirm.svelte.js');
    if (!(await confirmMoney({ title: `Mark ${rows.length} matched invoice${rows.length === 1 ? '' : 's'} paid by e-transfer?`, body: rows.map((r) => '#' + r.match.num).join(', '), confirmLabel: 'Yes, mark paid' }))) return;
    etBusy = true;
    const done = new Set(etDone);
    let n = 0;
    try {
      for (const r of rows) {
        await markInvoicePaid(r.match.id, 'etransfer', { confirmed: true });
        done.add(r.match.id);
        n++;
      }
      toast.success('Marked ' + n + ' invoice' + (n === 1 ? '' : 's') + ' paid by e-transfer');
    } catch (e) {
      toast.error(n
        ? `${n} marked paid. ` + actionFailed(`apply the other ${rows.length - n}`, e)
        : actionFailed('apply the exact matches', e));
    } finally {
      // COMMIT WHAT LANDED, even on a failure part-way down the list. A write
      // that succeeded is a payment on the books; leaving its id out of
      // `etDone` would drop that invoice from `etOpenInvoices` on the next
      // recompute, and matchDeposits — working from a smaller pool — would
      // re-pair its deposit onto somebody else's invoice.
      etDone = done;
      etBusy = false;
    }
  }

  // Manual invoice — bill without completing a job. Creates a blank draft
  // and opens the drill straight on its Build tab (client picker + catalog
</script>

  <Modal bind:open title="E-transfers" size="lg">
    <div class="et">
      <p class="et-lede">
        Paste the Interac notification emails below — the whole block, in any
        order. Each deposit is matched against the {etOpenInvoices.length} open
        invoice{etOpenInvoices.length === 1 ? '' : 's'} by amount and by name.
        Nothing is written until you mark a row paid.
      </p>
      <label class="et-field">
        <span class="et-label">Pasted emails</span>
        <textarea
          class="et-input"
          bind:value={etBlob}
          rows="6"
          inputmode="text"
          autocapitalize="none"
          autocorrect="off"
          spellcheck="false"
          placeholder="INTERAC e-Transfer: Jane Doe sent you money…"
        ></textarea>
      </label>

      {#if etBlob.trim() && etRows.length === 0}
        <p class="et-none">Nothing in that text reads as a deposit. Paste the full notification email, subject line included.</p>
      {:else if etRows.length > 0}
        <div class="et-head">
          <span class="et-count">{etRows.length} deposit{etRows.length === 1 ? '' : 's'} read</span>
          {#if etSafe.length > 0}
            <button class="et-apply" type="button" onclick={etApplyAllSafe} disabled={etBusy}>
              {etBusy ? 'Applying…' : `Apply all exact (${etSafe.length})`}
            </button>
          {/if}
        </div>
        <ul class="et-rows">
          {#each etRows as row, ri (row.i ?? ri)}
            {@const settled = !!row.match && etDone.has(row.match.id)}
            <li class="et-row" class:et-row-done={settled}>
              <span class="et-who">
                <span class="et-name">{row.name || 'Name not read'}</span>
                <span class="et-why">{row.why}</span>
              </span>
              <span class="et-amt">{row.amount == null ? '—' : money(row.amount)}</span>
              <span class="et-verdict">
                <i class="rs-dot" data-tone={row.confidence === 'exact' ? 'green' : row.confidence === 'none' ? 'cold' : 'amber'} aria-hidden="true"></i>
                {row.confidence === 'exact' ? 'Exact' : row.confidence === 'amount' ? 'Amount only' : row.confidence === 'name' ? 'Name only' : row.confidence === 'multiple' ? 'Several' : 'No match'}
              </span>
              <span class="et-act">
                {#if settled}
                  <span class="et-settled">Marked paid</span>
                {:else if row.match}
                  <button class="et-mark" type="button" onclick={() => etMarkPaid(row)} disabled={etBusy}>
                    Mark #{row.match.num} paid
                  </button>
                {:else}
                  <span class="et-settled">—</span>
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Modal>

<style>
  .et-lede { font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .et-field { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }
  .et-label { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .et-input {
    width: 100%;
    min-height: 132px;
    resize: vertical;
    font: inherit;
    /* 16px, always: anything smaller and iOS zooms the whole sheet on focus. */
    font-size: var(--t-md);
    line-height: 1.45;
    color: var(--ink-0);
    background: var(--bg-1);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    padding: var(--s-3);
  }
  .et-input:focus { outline: none; border-color: var(--accent-edge); }
  .et-none { font-size: var(--t-sm); color: var(--ink-3); }
  .et-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .et-count { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .et-apply {
    appearance: none;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: #fff;
    background: var(--accent-solid);
    border: 1px solid var(--accent-edge);
    min-height: 44px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .et-apply:hover:not(:disabled) { background: var(--accent-solid-hover); }
  }
  .et-apply:active { background: var(--accent-solid-press); transition-duration: 0s; }
  .et-apply:disabled { cursor: progress; }
  .et-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .et-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 96px 118px auto;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) 0;
    border-top: 1px solid var(--panel-line);
    min-height: 56px;
  }
  /* A settled row stays on screen and stops offering the button — it is a
     receipt now, not an action. */
  .et-row-done .et-name { color: var(--ink-2); }
  .et-who { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .et-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .et-why { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.4; }
  .et-amt {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    text-align: right;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .et-verdict {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .et-act { display: flex; justify-content: flex-end; min-width: 0; }
  .et-mark {
    appearance: none;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: 1px solid var(--panel-line);
    min-height: 44px;
    padding: 0 var(--s-3);
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .et-mark:hover:not(:disabled) { color: var(--ink-0); background: var(--fill-hover); border-color: var(--line-2); }
  }
  .et-mark:disabled { cursor: progress; }
  .et-settled { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); white-space: nowrap; }
  @media (max-width: 560px) {
    .et-row {
      grid-template-columns: minmax(0, 1fr) auto;
      row-gap: var(--s-2);
    }
    .et-amt { text-align: right; }
    .et-verdict { grid-column: 1; }
    .et-act { grid-column: 2; }
  }
</style>
