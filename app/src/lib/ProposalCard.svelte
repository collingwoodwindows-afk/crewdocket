<script>
  // One confirm card for every assistant proposal — the same structured
  // "New booking" card the landing demo shows: a titled head with a status
  // pill, labelled rows, a money breakdown when there is one, and a single
  // primary commit. Shared by the side panel and the Tell screen.
  import { store } from './store.svelte.js';
  import { money, moneyCents, invoiceTotals, fmtTime, dayLabel } from './format.js';
  import { hstRate } from './settings.svelte.js';
  import { taxLabel } from './business.js';

  let { preview, busy = false, onconfirm, oncancel, onedit } = $props();
  // The card the assistant built (lib/aiTools.js cardFor): title, rows, money,
  // verb. The older propose_* mapping below stays only as a fallback.
  const card = $derived(preview.card || null);

  const META = {
    propose_create_client:     { title: 'New client',        verb: 'Add client' },
    propose_update_client:     { title: 'Update client',     verb: 'Save changes' },
    propose_create_job:        { title: 'New booking',       verb: 'Confirm & book' },
    propose_mark_job_done:     { title: 'Mark job done',     verb: 'Mark done' },
    propose_mark_invoice_paid: { title: 'Mark invoice paid', verb: 'Mark paid' },
    propose_create_quote:      { title: 'New quote',         verb: 'Create quote' },
    propose_set_quote_status:  { title: 'Move quote',        verb: 'Move quote' },
    propose_create_lead:       { title: 'New lead',          verb: 'Add lead' },
    propose_add_cleaner_extra: { title: 'Crew adjustment',   verb: 'Log it' },
    propose_record_payout:     { title: 'Record payout',     verb: 'Record payout' }
  };

  const meta = $derived(card ? { title: card.title, verb: card.verb } : (META[preview.action] || { title: 'Confirm action', verb: 'Confirm' }));
  const input = $derived(preview.input || {});

  const clientById = $derived(new Map((store.clients || []).map(c => [c.id, c])));
  const jobById    = $derived(new Map((store.jobs || []).map(j => [j.id, j])));

  function clientName(id) {
    const c = clientById.get(Number(id)) || clientById.get(id);
    return c?.name || (id != null ? `Client #${id}` : '');
  }
  function when(date, time) {
    const d = date ? dayLabel(date) : '';
    const t = time ? fmtTime(time) : '';
    return [d, t].filter(Boolean).join(' · ');
  }
  const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');

  const rows = $derived.by(() => {
    if (card) return card.rows || [];
    const i = input;
    const r = [];
    const add = (label, value, tag) => { if (value !== undefined && value !== null && value !== '') r.push({ label, value: String(value), tag }); };
    switch (preview.action) {
      case 'propose_create_client':
        add('Client', i.name, 'New');
        add('Phone', i.phone); add('Email', i.email); add('Address', i.address);
        add('Service', i.service); add('Notes', i.notes);
        break;
      case 'propose_update_client':
        add('Client', clientName(i.id));
        add('Name', i.name); add('Phone', i.phone); add('Email', i.email);
        add('Address', i.address); add('Service', i.service); add('Notes', i.notes);
        break;
      case 'propose_create_job': {
        const c = clientById.get(Number(i.client_id));
        add('Client', clientName(i.client_id));
        add('Address', c?.address);
        add('When', when(i.date, i.time));
        if (i.dur) add('Length', `${i.dur} ${Number(i.dur) === 1 ? 'hour' : 'hours'}`);
        add('Service', i.service);
        add('Crew', i.cleaner || 'Unassigned');
        add('Notes', i.notes);
        break;
      }
      case 'propose_mark_job_done': {
        const j = jobById.get(Number(i.id));
        add('Job', j ? `${clientName(j.clientId ?? j.client_id)}${j.service ? ' · ' + j.service : ''}` : `Job #${i.id}`);
        if (j) add('When', when(j.date, j.time));
        add('Paid by', i.payMethod);
        add('Cash with', i.cashCollector);
        break;
      }
      case 'propose_mark_invoice_paid':
        add('Invoice', `#${i.num}`);
        add('Paid by', i.payMethod);
        add('Cash with', i.cashCollector);
        break;
      case 'propose_create_quote':
        add('Client', clientName(i.client_id));
        add('Title', i.title); add('Service', i.service);
        if (i.deposit_pct) add('Deposit', `${i.deposit_pct}%`);
        break;
      case 'propose_set_quote_status':
        add('Quote', `#${i.num}`);
        add('Move to', cap(i.status));
        break;
      case 'propose_create_lead':
        add('Lead', i.name, 'New');
        add('Phone', i.phone); add('Email', i.email); add('Address', i.address);
        add('Service', i.service); add('Source', i.source); add('Notes', i.notes);
        break;
      case 'propose_add_cleaner_extra':
        add('Crew', i.cleaner);
        add('Type', i.type === 'deduct' ? 'Deduction' : 'Bonus');
        add('Date', i.date ? dayLabel(i.date) : 'Today');
        add('Note', i.note);
        break;
      case 'propose_record_payout':
        add('Pay', i.crew_member);
        add('Method', i.method);
        add('Date', i.date ? dayLabel(i.date) : 'Today');
        add('Note', i.note);
        break;
    }
    return r;
  });

  // Money block — a real breakdown where the tool carries a price.
  const quoteLines = $derived(preview.action === 'propose_create_quote' && Array.isArray(input.lines) ? input.lines : []);
  const totals = $derived.by(() => {
    if (card) return card.money ? { total: card.money.sub, hst: card.money.tax, grand: card.money.total, withTax: true } : null;
    const i = input;
    if (preview.action === 'propose_create_job' && Number(i.total) > 0) {
      return { ...invoiceTotals(Number(i.total), true, hstRate()), withTax: true };
    }
    if (quoteLines.length) {
      const sub = quoteLines.reduce((s, l) => s + (Number(l.qty) || 1) * (Number(l.rate) || 0), 0);
      return { ...invoiceTotals(sub, i.includeHst !== false, hstRate()), withTax: i.includeHst !== false };
    }
    return null;
  });
  const flatAmount = $derived(card ? (card.amount ?? null) :
    (preview.action === 'propose_record_payout' || preview.action === 'propose_add_cleaner_extra') && input.amount != null
      ? Number(input.amount) * (input.type === 'deduct' ? -1 : 1)
      : null
  );
  const taxName = $derived(card?.money?.taxName || `${taxLabel() || 'HST'} ${Math.round(hstRate() * 1000) / 10}%`);
</script>

<article class="pc" aria-label={meta.title}>
  <header class="pc-head">
    <h3 class="pc-title">{meta.title}</h3>
    <span class="pc-pill">Needs your OK</span>
  </header>

  {#if rows.length}
    <dl class="pc-rows">
      {#each rows as row (row.label)}
        <div class="pc-row">
          <dt>{row.label}</dt>
          <dd>{row.value}{#if row.tag}<span class="pc-tag">{row.tag}</span>{/if}</dd>
        </div>
      {/each}
    </dl>
  {:else if preview.summary}
    <p class="pc-summary">{preview.summary}</p>
  {/if}

  {#if quoteLines.length}
    <ul class="pc-lines">
      {#each quoteLines as l, k (k)}
        <li><span>{(Number(l.qty) || 1) > 1 ? `${l.qty} × ` : ''}{l.description}</span><span>{moneyCents((Number(l.qty) || 1) * (Number(l.rate) || 0))}</span></li>
      {/each}
    </ul>
  {/if}

  {#if totals}
    <div class="pc-money">
      {#if totals.withTax}
        <div class="pc-m"><span>Subtotal</span><span>{moneyCents(totals.total)}</span></div>
        <div class="pc-m"><span>{taxName}</span><span>{moneyCents(totals.hst)}</span></div>
      {/if}
      <div class="pc-m pc-total"><span>Total</span><span>{moneyCents(totals.grand)}</span></div>
    </div>
  {:else if flatAmount != null}
    <div class="pc-money">
      <div class="pc-m pc-total"><span>Amount</span><span>{flatAmount < 0 ? '−' : ''}{money(Math.abs(flatAmount))}</span></div>
    </div>
  {/if}

  <footer class="pc-acts">
    <button class="pc-btn" type="button" onclick={onedit || oncancel}>{onedit ? 'Edit' : 'Cancel'}</button>
    <button class="pc-btn pc-primary" type="button" disabled={busy} onclick={onconfirm}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
      {meta.verb}
    </button>
  </footer>
</article>

<style>
  .pc {
    background: #fff;
    border: 1px solid var(--v2-line, #e6e8eb);
    border-radius: var(--r-lg);
    box-shadow: var(--v2-sh1, 0 1px 2px rgba(16,24,40,.05));
    overflow: hidden;
    font-variant-numeric: tabular-nums;
  }
  .pc-head {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--v2-line, #e6e8eb);
  }
  .pc-title { margin: 0; font-size: 14px; font-weight: 600; color: var(--v2-ink, var(--ink)); letter-spacing: -0.005em; }
  .pc-pill {
    font-size: var(--t-xs); font-weight: 600; line-height: 1;
    padding: 5px 8px; border-radius: var(--r-pill);
    color: var(--v2-warn, var(--rust)); background: var(--v2-warn-soft, #fef3c7);
    white-space: nowrap;
  }
  .pc-rows { margin: 0; padding: 4px 16px; }
  .pc-row {
    display: flex; align-items: baseline; justify-content: space-between; gap: 16px;
    padding: 9px 0;
    border-bottom: 1px solid var(--v2-line, #eef0f2);
  }
  .pc-row:last-child { border-bottom: 0; }
  .pc-row dt { font-size: var(--t-sm); color: var(--v2-mute, var(--ink-soft)); flex: none; }
  .pc-row dd {
    margin: 0; font-size: var(--t-sm); font-weight: 500; color: var(--v2-ink, var(--ink));
    text-align: right; min-width: 0; overflow-wrap: anywhere;
    display: inline-flex; align-items: center; gap: 6px; justify-content: flex-end;
  }
  .pc-tag {
    font-size: var(--t-xs); font-weight: 700; letter-spacing: 0; 
    color: var(--v2-brand-ink, var(--accent-ink)); background: var(--v2-brand-soft, var(--carbon-wash));
    padding: 3px 6px; border-radius: 6px;
  }
  .pc-summary { margin: 0; padding: 12px 16px; font-size: 14px; line-height: 1.5; color: var(--v2-ink, var(--ink)); }
  .pc-lines { list-style: none; margin: 0 16px; padding: 8px 0; border-top: 1px solid var(--v2-line, #eef0f2); }
  .pc-lines li { display: flex; justify-content: space-between; gap: 12px; font-size: var(--t-sm); color: var(--v2-ink-2, var(--ink-1)); padding: 3px 0; }
  .pc-money {
    margin: 4px 12px 0; padding: 10px 12px;
    background: var(--v2-soft, #f6f7f9); border-radius: var(--r-lg);
    display: flex; flex-direction: column; gap: 4px;
  }
  .pc-m { display: flex; justify-content: space-between; font-size: var(--t-label); color: var(--v2-mute, var(--ink-soft)); }
  .pc-total {
    font-size: 14px; font-weight: 700; color: var(--v2-ink, var(--ink));
    padding-top: 6px; margin-top: 2px; border-top: 1px solid var(--v2-line, #e6e8eb);
  }
  .pc-money .pc-total:only-child { border-top: 0; padding-top: 0; margin-top: 0; }
  .pc-acts { display: flex; gap: 8px; padding: 12px; }
  .pc-btn {
    appearance: none; cursor: pointer;
    height: 40px; padding: 0 16px; border-radius: var(--r-lg);
    font: inherit; font-size: var(--t-sm); font-weight: 600;
    border: 1px solid var(--v2-line-2, #d9dde3); background: #fff; color: var(--v2-ink, var(--ink));
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    transition: background-color .15s var(--v2-ease, ease), border-color .15s var(--v2-ease, ease);
  }
  .pc-btn:hover { background: var(--v2-soft, #f6f7f9); }
  .pc-primary {
    flex: 1;
    background: var(--v2-brand, var(--accent-ink)); border-color: var(--v2-brand, var(--accent-ink)); color: #fff;
  }
  .pc-primary:hover { background: var(--v2-brand-ink, var(--accent-ink)); border-color: var(--v2-brand-ink, var(--accent-ink)); }
  .pc-primary:disabled { opacity: .55; cursor: default; }
  .pc-btn:focus-visible { outline: 2px solid var(--v2-brand, var(--accent-ink)); outline-offset: 2px; }
</style>
