<script>
  // Every invoice, searchable — by number, name, amount, phone or address.
  // Money's main page only shows what's open and recently paid; this is how
  // you find the one from March.
  import { store } from './store.svelte.js';
  import { money, moneyCents, invoiceDue } from './format.js';
  import { isInvoicePaid } from './pay.js';
  import { openInvoice } from './drills.svelte.js';
  import Modal from './Modal.svelte';

  let { open = $bindable(false) } = $props();
  let q = $state('');
  let show = $state('all');   // all | unpaid | paid
  let limit = $state(60);

  $effect(() => { if (open) { q = ''; limit = 60; } });

  const clientOf = (i) => (store.clients || []).find((c) => c.id === i.clientId);
  const nameOf = (i) => clientOf(i)?.name || i.clientName || 'No client';
  const digits = (s) => String(s || '').replace(/\D/g, '');

  const list = $derived.by(() => {
    const t = q.trim().toLowerCase();
    const d = digits(t);
    const amt = Number(t.replace(/[$,]/g, ''));
    return (store.invoices || [])
      .filter((i) => !i.voided && !i.deletedAt && i.status !== 'void')
      .filter((i) => show === 'all' || (show === 'paid') === isInvoicePaid(i))
      .filter((i) => {
        if (!t) return true;
        const c = clientOf(i) || {};
        if (String(i.id) === t.replace(/^#/, '')) return true;
        if (nameOf(i).toLowerCase().includes(t)) return true;
        if (String(c.address || i.clientAddress || '').toLowerCase().includes(t)) return true;
        if (d.length >= 3 && digits(c.phone || i.clientPhone).includes(d)) return true;
        if (amt > 0 && (Math.abs((Number(i.total) || 0) - amt) < 0.5 || Math.abs(invoiceDue(i) - amt) < 0.5)) return true;
        return false;
      })
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')) || (Number(b.id) - Number(a.id)));
  });
  const shown = $derived(list.slice(0, limit));
  const total = $derived(list.reduce((s, i) => s + invoiceDue(i), 0));
  const day = (d) => { try { return new Date(String(d).slice(0, 10) + 'T12:00').toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; } };

  function pick(i) { open = false; setTimeout(() => openInvoice(i.id), 350); }
</script>

<Modal bind:open title="All invoices" size="lg">
  <input class="is-q" type="search" bind:value={q} placeholder="Number, name, amount, phone, street…" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" />
  <div class="is-seg" role="tablist" aria-label="Show">
    {#each [['all', 'All'], ['unpaid', 'Unpaid'], ['paid', 'Paid']] as [k, l] (k)}
      <button type="button" role="tab" aria-selected={show === k} class:on={show === k} onclick={() => (show = k)}>{l}</button>
    {/each}
  </div>
  <p class="is-sum">{list.length} {list.length === 1 ? 'invoice' : 'invoices'} · {money(total)}</p>
  <ul class="is-list">
    {#each shown as i (i.id)}
      <li><button type="button" class="is-row" onclick={() => pick(i)}>
        <span class="is-who"><b>{nameOf(i)}</b><small>#{i.id} · {day(i.date || i.createdAt)}</small></span>
        <span class="is-amt"><b>{moneyCents(invoiceDue(i))}</b><small class:paid={isInvoicePaid(i)}>{isInvoicePaid(i) ? 'Paid' : 'Unpaid'}</small></span>
      </button></li>
    {:else}
      <li class="is-none">Nothing matches.</li>
    {/each}
  </ul>
  {#if list.length > shown.length}<button type="button" class="is-more" onclick={() => (limit += 100)}>Show more ({list.length - shown.length} left)</button>{/if}
</Modal>

<style>
  .is-q { width: 100%; box-sizing: border-box; min-height: 48px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--v2-line); background: var(--v2-soft); font: inherit; font-size: 16px; color: var(--v2-ink); }
  .is-q:focus { outline: 2px solid var(--v2-brand); background: var(--v2-bg); }
  .is-seg { display: flex; gap: 4px; margin: 10px 0 4px; padding: 3px; border-radius: 12px; background: var(--v2-soft); border: 1px solid var(--v2-line); }
  .is-seg button { flex: 1; min-height: 38px; border: 0; border-radius: 9px; background: transparent; font: inherit; font-size: 14px; font-weight: 600; color: var(--v2-mute); cursor: pointer; }
  .is-seg button.on { background: var(--v2-bg); color: var(--v2-ink); box-shadow: var(--v2-sh1); }
  .is-sum { margin: 8px 2px; font-size: 12px; color: var(--v2-mute); }
  .is-list { list-style: none; margin: 0; padding: 0; }
  .is-row { all: unset; box-sizing: border-box; width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; min-height: 56px; padding: 10px 4px; border-bottom: 1px solid var(--v2-line); cursor: pointer; }
  .is-row:focus-visible { outline: 2px solid var(--v2-brand); border-radius: 8px; }
  .is-who, .is-amt { display: grid; gap: 2px; min-width: 0; }
  .is-amt { text-align: right; flex: none; }
  .is-who b { font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .is-amt b { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
  small { font-size: 12px; color: var(--v2-mute); }
  small.paid { color: var(--v2-brand-ink, #047857); }
  .is-none { padding: 16px 4px; color: var(--v2-mute); }
  .is-more { all: unset; display: block; margin-top: 10px; padding: 12px 4px; min-height: 44px; box-sizing: border-box; color: var(--v2-brand-ink, #047857); font-weight: 600; cursor: pointer; }
</style>
