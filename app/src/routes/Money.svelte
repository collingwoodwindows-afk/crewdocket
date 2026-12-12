<script>
  import { untrack } from 'svelte';
  import { money, moneyCents, todayISO, isoOffsetDays, invoiceDue, invoiceBalance, stampMs } from '../lib/format.js';
  import { isInvoicePaid } from '../lib/pay.js';
  import { store, scopedInvoices, canManage, isAdminView } from '../lib/store.svelte.js';
  import { openInvoice } from '../lib/drills.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  import ChaseQueue from '../lib/ChaseQueue.svelte';
  import Icon from '../lib/Icon.svelte';
  import { QUICK_ITEMS } from '../lib/quickAdd.js';
  import ETransferMatch from '../lib/ETransferMatch.svelte';
  import { etInbox, watchEtInbox } from '../lib/etransferInbox.svelte.js';
  import { route } from '../lib/router.svelte.js';
  let etOpen = $state(false);
  // Deposits Gmail forwarded wait here; a push about one lands on ?etransfer=1.
  $effect(() => { if (canManage() && store.loadState !== 'loading') return untrack(watchEtInbox); });
  $effect(() => { if (route.query?.etransfer === '1' && canManage()) etOpen = true; });

  const isAdmin = $derived(canManage());
  // Void / deleted bills are not money owed or earned.
  const live = (i) => i && i.void !== true && i.deleted !== true && !i.deletedAt && String(i.status || '').toLowerCase() !== 'void';
  const invoices = $derived((isAdmin ? store.invoices : scopedInvoices()).filter(live));
  const loading = $derived(store.loadState === 'loading');
  const clientById = $derived(new Map((store.clients || []).map((c) => [c.id, c])));
  const nameOf = (i) => i.clientName || clientById.get(i.clientId)?.name || store.jobs.find((j) => j.id === i.jobId)?.clientName || 'Client';
  const today = $derived(todayISO());
  let chaseOpen = $state(false);

  const dayMs = 864e5;
  const issuedMs = (i) => stampMs(i.date) || stampMs(i.createdAt);
  const paidMs = (i) => stampMs(i.paidAt) || issuedMs(i);
  const dueIso = (i) => i.dueDate || (i.date ? isoOffsetDays(String(i.date).slice(0, 10), 14) : '');

  const unpaid = $derived(invoices.filter((i) => !isInvoicePaid(i)));
  const paid = $derived(invoices.filter(isInvoicePaid));
  const owed = $derived(unpaid.reduce((s, i) => s + invoiceBalance(i), 0));

  const monthStart = $derived(new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime());
  const monthIn = $derived(paid.filter((i) => paidMs(i) >= monthStart).reduce((s, i) => s + invoiceDue(i), 0));
  const monthName = new Date().toLocaleDateString(undefined, { month: 'long' });

  const weeks = $derived.by(() => {
    const nowMs = Date.now();
    const out = [];
    for (let k = 7; k >= 0; k--) {
      const hi = nowMs - k * 7 * dayMs;
      const lo = hi - 7 * dayMs;
      const v = paid.filter((i) => { const t = paidMs(i); return t > lo && t <= hi; })
        .reduce((s, i) => s + invoiceDue(i), 0);
      const d = new Date(lo + dayMs);
      out.push({ v, label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) });
    }
    return out;
  });
  const peak = $derived(Math.max(1, ...weeks.map((w) => w.v)));
  const last4 = $derived(weeks.slice(4).reduce((s, w) => s + w.v, 0));
  const prior4 = $derived(weeks.slice(0, 4).reduce((s, w) => s + w.v, 0));
  const trend = $derived(prior4 > 0 ? Math.round(((last4 - prior4) / prior4) * 100) : null);

  const paidRate = $derived(invoices.length ? Math.round((paid.length / invoices.length) * 100) : 0);
  const avgDays = $derived.by(() => {
    const spans = paid.map((i) => (stampMs(i.paidAt) && issuedMs(i) ? (stampMs(i.paidAt) - issuedMs(i)) / dayMs : null))
      .filter((d) => d != null && d >= 0 && d < 365);
    return spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : null;
  });

  const lateness = (i) => {
    const due = dueIso(i);
    if (!due) return 0;
    return Math.round((new Date(today + 'T12:00:00') - new Date(due + 'T12:00:00')) / dayMs);
  };
  const bucket = (i) => { const l = lateness(i); return l > 0 ? 'late' : l > -4 ? 'soon' : 'ok'; };
  const owedList = $derived([...unpaid].sort((a, b) => lateness(b) - lateness(a)));
  const sumOf = (b) => unpaid.filter((i) => bucket(i) === b).reduce((s, i) => s + invoiceBalance(i), 0);
  const aging = $derived({ ok: sumOf('ok'), soon: sumOf('soon'), late: sumOf('late') });
  const lateCount = $derived(unpaid.filter((i) => bucket(i) === 'late').length);

  const statusText = (i) => {
    const l = lateness(i);
    if (l > 0) return `${l} ${l === 1 ? 'day' : 'days'} late`;
    if (l === 0) return 'Due today';
    return `Due in ${-l} ${l === -1 ? 'day' : 'days'}`;
  };
  const metaOf = (i) => {
    const bits = [i.num ? `#${i.num}` : null];
    const s = stampMs(i.sentAt);
    bits.push(s ? `sent ${new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : 'not sent yet');
    if (i.cleaner) bits.push(Array.isArray(i.cleaner) ? i.cleaner.join(', ') : i.cleaner);
    return bits.filter(Boolean).join(' · ');
  };
  const recentPaid = $derived([...paid].sort((a, b) => paidMs(b) - paidMs(a)).slice(0, 5));
  const initials = (name) =>
    String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

  // The shared create path (quickAdd.js): makes the draft and opens it, from
  // any page. A bare 'quickadd:invoice' event only reached the old Invoices
  // page, so this button did nothing.
  const newInvoice = () => QUICK_ITEMS.invoice.onclick();
  import InvoiceSearch from '../lib/InvoiceSearch.svelte';
  let searchOpen = $state(false);
</script>

<div class="v2 rise">
  <header class="hero">
    <div>
      <p class="eyebrow"><Icon name="wallet" size={14} />Money · {monthName}</p>
      <h1>{money(owed)} out there.<br /><span class="m">{money(monthIn)} in this month.</span></h1>
    </div>
    {#if isAdmin}
      <div class="hero-acts">
        <button class="btn" onclick={() => (searchOpen = true)}><Icon name="search" size={16} />All invoices</button>
        <button class="btn" onclick={() => (etOpen = true)} title="Match Interac e-Transfers to open invoices"><Icon name="inbox" size={16} />Match e-transfers{#if etInbox.items.length}<span class="cnt" aria-label="{etInbox.items.length} waiting">{etInbox.items.length}</span>{/if}</button>
        <button class="btn" onclick={() => (chaseOpen = true)}><Icon name="clock" size={16} />Chase queue</button>
        <button class="btn p" onclick={newInvoice}><Icon name="plus" size={16} />New invoice</button>
      </div>
    {/if}
  </header>

  {#if loading}
    <div class="card skel" aria-busy="true">Loading your money…</div>
  {:else}
    <section class="card" aria-labelledby="owe-h">
      <div class="head">
        <h2 id="owe-h">Who owes you</h2>
        {#if isAdmin && lateCount}
          <button class="btn ink" onclick={() => (chaseOpen = true)}><Icon name="send" size={15} />Chase {lateCount} late</button>
        {:else}
          <span class="sub sm num">{unpaid.length} open {unpaid.length === 1 ? 'invoice' : 'invoices'}</span>
        {/if}
      </div>
      {#if unpaid.length}
        <div class="aging" aria-hidden="true">
          {#if aging.ok}<i style="flex:{aging.ok};background:var(--v2-brand)"></i>{/if}
          {#if aging.soon}<i style="flex:{aging.soon};background:color-mix(in srgb,var(--v2-brand) 45%,var(--v2-line))"></i>{/if}
          {#if aging.late}<i style="flex:{aging.late};background:var(--v2-warn)"></i>{/if}
        </div>
        <div class="legend">
          <span><i style="background:var(--v2-brand)"></i>Not due · {money(aging.ok)}</span>
          <span><i style="background:color-mix(in srgb,var(--v2-brand) 45%,var(--v2-line))"></i>Due soon · {money(aging.soon)}</span>
          <span><i style="background:var(--v2-warn)"></i>Late · {money(aging.late)}</span>
        </div>
        <div class="list">
          {#each owedList as i (i.id)}
            <button class="inv" onclick={() => openInvoice(i.id)}>
              <span class="av">{initials(nameOf(i))}</span>
              <span class="grow"><b>{nameOf(i)}</b><span>{metaOf(i)}<em class="m-st" class:late={bucket(i) === 'late'}>{' · '}{statusText(i)}</em></span></span>
              <span class="pill m-pill {bucket(i) === 'late' ? 'w' : 'g'}">{#if bucket(i) === 'late'}<i></i>{/if}{statusText(i)}</span>
              <span class="amt num">{moneyCents(invoiceBalance(i))}</span>
            </button>
          {/each}
        </div>
      {:else}
        <p class="sub caught">Nobody owes you anything right now.</p>
      {/if}
    </section>

    <div class="grid2">
      <section class="card" aria-labelledby="chart-h">
        <div class="head">
          <h2 id="chart-h">Collected, last 8 weeks</h2>
          {#if trend != null}<span class="pill {trend < 0 ? 'w' : ''}">{trend >= 0 ? '+' : ''}{trend}% vs prior 4 weeks</span>{/if}
        </div>
        <div class="chart">
          {#each weeks as w, k}
            <div class="c" class:on={k === weeks.length - 1} style="--i:{k}">
              <em class="num">{money(w.v)}</em>
              <i style="height:{(w.v / peak) * 78}%"></i>
              <span>{w.label}</span>
            </div>
          {/each}
        </div>
      </section>

      <section class="card stack" aria-labelledby="speed-h">
        <h2 id="speed-h">How fast you get paid</h2>
        <div class="speed">
          <div class="ring" style="--p:{paidRate}"><div class="num">{paidRate}%</div></div>
          <div>
            <b class="num">{avgDays != null ? `${avgDays.toFixed(1)} days` : 'No data yet'}</b>
            <p class="sub sm">Average time from invoice to payment. {paid.length} of {invoices.length} invoices paid.</p>
          </div>
        </div>
        {#if recentPaid.length}
          <div>
            <p class="sub sm">Recently paid</p>
            {#each recentPaid as i (i.id)}
              <button class="inv" onclick={() => openInvoice(i.id)}>
                <span class="grow"><b>{nameOf(i)}</b><span>{new Date(paidMs(i)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></span>
                <span class="amt num">{money(invoiceDue(i))}</span>
              </button>
            {/each}
          </div>
        {/if}
      </section>
    </div>

    {#if isAdmin}
      <nav class="links" aria-label="More money">
        <button class="link" onclick={() => navigate('/quotes')}>
          <span class="ico"><Icon name="quote" size={18} /></span>
          <span class="grow"><b>Quotes</b><span>Work you've priced but not booked</span></span>
        </button>
        <button class="link" onclick={() => navigate('/crew')}>
          <span class="ico"><Icon name="crew" size={18} /></span>
          <span class="grow"><b>Crew pay</b><span>What you owe your crew, and settling up</span></span>
        </button>
        {#if isAdminView()}
          <button class="link" onclick={() => navigate('/admin')}>
            <span class="ico"><Icon name="trending-up" size={18} /></span>
            <span class="grow"><b>Profit</b><span>Revenue, costs and margin by month</span></span>
          </button>
        {/if}
      </nav>
    {/if}
  {/if}
</div>

{#if isAdmin}<ChaseQueue bind:open={chaseOpen} /><ETransferMatch bind:open={etOpen} />{/if}
<InvoiceSearch bind:open={searchOpen} />

<style>
  .cnt {
    display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 6px;
    margin-left: 6px; border-radius: 999px; font-size: 12px; font-weight: 700; line-height: 1;
    background: var(--accent-solid, #2563eb); color: #fff; font-variant-numeric: tabular-nums;
  }
  .m-st { display: none; font-style: normal; }
  .m-st.late { color: var(--v2-warn, #b45309); font-weight: 600; }
  @media (max-width: 720px) { :global(.v2) .m-pill { display: none !important; } .m-st { display: inline; } }
</style>
