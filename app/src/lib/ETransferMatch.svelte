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
  import { etInbox, emailText, settleEmail, loadLink, makeScript, disconnect } from './etransferInbox.svelte.js';
  import { timeAgo } from './format.js';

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
  // Emails Gmail forwarded, plus any settled from this sheet (kept so the row
  // stays on screen as a receipt after its email leaves the waiting list).
  let etKept = $state([]);
  const etEmails = $derived([...etKept, ...etInbox.items.filter((e) => !etKept.some((k) => k.id === e.id))]);
  const etRows = $derived.by(() => {
    const fromMail = etEmails.flatMap((e) => parseDeposits(emailText(e)).map((d) => ({ ...d, src: e.id, at: e.receivedAt })));
    const pasted = etBlob.trim() ? parseDeposits(etBlob.trim()) : [];
    const all = [...fromMail, ...pasted].map((d, k) => ({ ...d, i: k }));
    return all.length ? matchDeposits(all, etOpenInvoices) : [];
  });
  function keepAndSettle(row, status) {
    if (!row?.src) return;
    const e = etInbox.items.find((x) => x.id === row.src);
    if (e && status === 'matched') etKept = [...etKept, e];
    settleEmail(row.src, status, row.match?.id ?? null);
  }
  let etSetup = $state(false);
  let etShowPaste = $state(false);
  let etCopied = $state(false);
  $effect(() => { if (open && etInbox.link == null) loadLink(); });
  async function etMakeScript() {
    try { await makeScript(); etSetup = true; }
    catch (e) { toast.error(e?.refused ? e.message : actionFailed('make the Gmail script', e)); }
  }
  async function etCopy() {
    try { await navigator.clipboard.writeText(etInbox.script); etCopied = true; setTimeout(() => (etCopied = false), 2000); }
    catch { toast.error('Copy did not work. Select the text and copy it.'); }
  }
  const etSafe = $derived(etRows.filter(r => r.confidence === AUTO_SAFE && r.match && !etDone.has(r.match.id)));

  async function etMarkPaid(row) {
    if (etBusy || !row?.match) return;
    etBusy = true;
    try {
      if ((await markInvoicePaid(row.match.id, 'etransfer')) === false) return;
      etDone = new Set(etDone).add(row.match.id);
      keepAndSettle(row, 'matched');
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
        keepAndSettle(r, 'matched');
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
      {#if etInbox.link?.connected}
        <div class="et-src">
          <Icon name="inbox" size={16} />
          <span class="et-src-text">
            <b>{etInbox.items.length ? `${etInbox.items.length} e-Transfer${etInbox.items.length === 1 ? '' : 's'} from Gmail` : 'Gmail is connected'}</b>
            <span>{etInbox.link.lastSeen ? 'Checked ' + timeAgo(etInbox.link.lastSeen) : 'Waiting for the first check'} · new ones show up here every 10 minutes</span>
          </span>
          <button class="et-link" type="button" onclick={() => disconnect().catch((e) => toast.error(actionFailed('disconnect Gmail', e)))} disabled={etInbox.busy}>Disconnect</button>
        </div>
      {:else if etInbox.link && etInbox.link.connected === false}
        <div class="et-src et-src-offer">
          <Icon name="inbox" size={16} />
          <span class="et-src-text">
            <b>Bring e-Transfers in by themselves</b>
            <span>A small script in your own Gmail sends only Interac emails here. No more pasting.</span>
          </span>
          <button class="et-apply" type="button" onclick={etMakeScript} disabled={etInbox.busy}>{etInbox.busy ? 'Making it…' : 'Set up'}</button>
        </div>
      {/if}
      {#if etSetup && etInbox.script}
        <div class="et-setup">
          <ol>
            <li>Open <b>script.google.com</b> on a computer, signed in to the Gmail that gets your e-Transfers, and start a new project.</li>
            <li>Paste this script over what's there and save.</li>
            <li>Pick <b>setup</b> at the top, press Run, and allow it. That's it.</li>
          </ol>
          <textarea class="et-input et-code" readonly rows="5" value={etInbox.script}></textarea>
          <button class="et-mark" type="button" onclick={etCopy}>{etCopied ? 'Copied' : 'Copy script'}</button>
        </div>
      {/if}
      <p class="et-lede">
        {#if etInbox.items.length}
          Each deposit is matched against the {etOpenInvoices.length} open
          invoice{etOpenInvoices.length === 1 ? '' : 's'} by amount and by name.
          Nothing is written until you mark a row paid.
        {:else}
          Paste the Interac notification emails below — the whole block, in any
          order. Each deposit is matched against the {etOpenInvoices.length} open
          invoice{etOpenInvoices.length === 1 ? '' : 's'} by amount and by name.
          Nothing is written until you mark a row paid.
        {/if}
      </p>
      {#if etEmails.length && !etShowPaste}
        <button class="et-link et-paste-more" type="button" onclick={() => (etShowPaste = true)}>Paste another email</button>
      {:else}
      <label class="et-field">
        <span class="et-label">{etEmails.length ? 'Paste another email' : 'Pasted emails'}</span>
        <textarea
          class="et-input"
          bind:value={etBlob}
          rows={etEmails.length ? 2 : 6}
          inputmode="text"
          autocapitalize="none"
          autocorrect="off"
          spellcheck="false"
          placeholder="INTERAC e-Transfer: Jane Doe sent you money…"
        ></textarea>
      </label>
      {/if}

      {#if etBlob.trim() && !etEmails.length && etRows.length === 0}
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
                <span class="et-why">{#if row.src}<span class="et-tag">From Gmail{row.at ? ', ' + timeAgo(row.at) : ''}</span>{/if}{row.why}</span>
              </span>
              <span class="et-amt">{row.amount == null ? '—' : moneyExact(row.amount)}</span>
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
                {:else if row.src}
                  <button class="et-mark et-quiet" type="button" onclick={() => keepAndSettle(row, 'dismissed')} title="Not a payment for an invoice here. Takes it off this list.">Dismiss</button>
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
  /* These two lived in the old Invoices page's styles and did not come along
     when the sheet moved to Money, so the sheet had no spacing and no dots. */
  .et { display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; }
  .rs-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--ink-4); }
  .rs-dot[data-tone="green"] { background: var(--green); }
  .rs-dot[data-tone="amber"] { background: var(--amber, #d97706); }
  .rs-dot[data-tone="cold"] { background: var(--ink-4); }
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
  .et-src {
    display: flex; align-items: center; gap: var(--s-3);
    padding: var(--s-3); border: 1px solid var(--panel-line); border-radius: var(--r-md);
    background: var(--bg-1); color: var(--ink-2);
  }
  .et-src-offer { border-style: dashed; }
  .et-src-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; font-size: var(--t-xs); line-height: 1.4; }
  .et-src-text b { font-size: var(--t-sm); color: var(--ink-0); font-weight: 600; }
  .et-link { appearance: none; background: none; border: 0; font: inherit; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); min-height: 44px; padding: 0 var(--s-2); cursor: pointer; }
  .et-setup { display: flex; flex-direction: column; gap: var(--s-3); font-size: var(--t-sm); color: var(--ink-1); }
  .et-setup ol { margin: 0; padding-left: 1.2em; display: flex; flex-direction: column; gap: var(--s-2); line-height: 1.45; }
  .et-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; min-height: 96px; }
  .et-tag { display: block; margin-bottom: 2px; font-weight: 600; color: var(--accent-ink, var(--ink-2)); }
  .et-quiet { color: var(--ink-3); }
  .et-paste-more { align-self: flex-start; padding: 0; color: var(--accent-ink, var(--ink-2)); }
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
