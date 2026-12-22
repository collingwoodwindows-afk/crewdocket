<script>
  import { money, quoteValue, stampMs } from '../lib/format.js';
  import { store, canManage } from '../lib/store.svelte.js';
  import { openLead, openQuote } from '../lib/drills.svelte.js';
  import Icon from '../lib/Icon.svelte';
  import { QUICK_ITEMS } from '../lib/quickAdd.js';
  import LeadImport from '../lib/LeadImport.svelte';
  import LeadFormPanel from '../lib/LeadFormPanel.svelte';
  // The website quote form (its link and setup) and lead import lived on the
  // old Leads page; they open from here now.
  let formOpen = $state(false);
  let importOpen = $state(false);
  import { navigate } from '../lib/router.svelte.js';

  const isAdmin = $derived(canManage());
  const loading = $derived(store.loadState === 'loading');
  const dayMs = 864e5;
  const now = Date.now();

  const leadStage = (l) => {
    const s = String(l.status || 'new').toLowerCase();
    return s === 'won' ? 'booked' : s;
  };
  const quoteStage = (q) => String(q.status || 'draft').toLowerCase();
  const nameKey = (s) => String(s || '').toLowerCase().trim();
  const ageDays = (stamp) => { const t = stampMs(stamp); return t ? Math.max(0, Math.floor((now - t) / dayMs)) : null; };
  const ageText = (d) => (d == null ? '' : d === 0 ? 'today' : d === 1 ? '1 day' : `${d} days`);
  const initials = (name) =>
    String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

  const leads = $derived(store.leads || []);
  const quotes = $derived(store.quotes || []);
  const quotedNames = $derived(new Set(quotes.map((q) => nameKey(q.clientName || q.contactName)).filter(Boolean)));

  const fromLead = (l) => ({
    key: 'l' + l.id, kind: 'lead', id: l.id,
    name: l.name || 'New lead',
    what: l.service || l.source || 'Lead',
    value: Number(l.total) || 0,
    age: ageDays(l.createdAt),
  });
  const fromQuote = (q) => {
    const s = quoteStage(q);
    return {
      key: 'q' + q.id, kind: 'quote', id: q.id,
      name: q.clientName || q.contactName || 'No client yet',
      what: s === 'viewed' ? 'Quote viewed' : s === 'sent' ? 'Quote sent' : s === 'draft' ? 'Draft quote' : 'Quote',
      value: quoteValue(q),
      age: ageDays(q.sentAt || q.createdAt),
      viewed: s === 'viewed',
      draft: s === 'draft',
    };
  };

  const recentMs = 30 * dayMs;
  const columns = $derived.by(() => {
    const fresh = leads.filter((l) => leadStage(l) === 'new').map(fromLead);
    const talking = leads.filter((l) => leadStage(l) === 'contacted').map(fromLead);
    const quoted = [
      ...quotes.filter((q) => ['draft', 'sent', 'viewed'].includes(quoteStage(q))).map(fromQuote),
      ...leads.filter((l) => leadStage(l) === 'quoted' && !quotedNames.has(nameKey(l.name))).map(fromLead),
    ];
    const won = [
      ...quotes.filter((q) => quoteStage(q) === 'accepted' && now - (stampMs(q.acceptedAt) || stampMs(q.createdAt) || 0) < recentMs).map(fromQuote),
      ...leads.filter((l) => leadStage(l) === 'booked' && now - (stampMs(l.updatedAt) || stampMs(l.createdAt) || 0) < recentMs && !quotedNames.has(nameKey(l.name))).map(fromLead),
    ];
    const byAge = (a, b) => (b.age ?? 0) - (a.age ?? 0);
    return [
      { k: 'new', label: 'New', hint: 'Reply fast', rows: fresh.sort(byAge) },
      { k: 'talking', label: 'Talking', hint: 'Get them a price', rows: talking.sort(byAge) },
      { k: 'quoted', label: 'Quoted', hint: 'Waiting on a yes', rows: quoted.sort(byAge) },
      { k: 'won', label: 'Won', hint: 'Last 30 days', rows: won },
    ];
  });

  const open = $derived(columns.slice(0, 3).flatMap((c) => c.rows));
  const inPlay = $derived(open.reduce((s, r) => s + r.value, 0));
  const wonValue = $derived(columns[3].rows.reduce((s, r) => s + r.value, 0));
  const closed = $derived(
    quotes.filter((q) => ['accepted', 'declined', 'expired'].includes(quoteStage(q))).length
  );
  const winRate = $derived(closed ? Math.round((quotes.filter((q) => quoteStage(q) === 'accepted').length / closed) * 100) : null);

  const nudges = $derived([
    ...columns[0].rows.filter((r) => (r.age ?? 0) >= 1).map((r) => ({ ...r, why: `New lead, no reply for ${ageText(r.age)}` })),
    ...columns[2].rows.filter((r) => !r.draft && (r.age ?? 0) >= 5).map((r) => ({ ...r, why: r.viewed ? `Viewed the quote ${ageText(r.age)} ago, no answer` : `Quote sent ${ageText(r.age)} ago, not opened` })),
  ].slice(0, 4));

  let phoneCol = $state('new');
  const openRow = (r) => (r.kind === 'lead' ? openLead(r.id) : openQuote(r.id));
  // The shared create path (quickAdd.js) — a bare event only reached the old
  // Leads / Quotes pages, so these buttons did nothing here.
  const fire = (name) => ({ 'quickadd:lead': QUICK_ITEMS.lead, 'quickadd:quote': QUICK_ITEMS.quote }[name]?.onclick() ?? window.dispatchEvent(new CustomEvent(name)));
</script>

<div class="v2 rise">
  <header class="hero">
    <div>
      <p class="eyebrow"><Icon name="leads" size={14} />Sales · pipeline</p>
      <h1>{money(inPlay)} in play.<br /><span class="m">{open.length} open {open.length === 1 ? 'deal' : 'deals'}{winRate != null ? ` · ${winRate}% win rate` : ''}</span></h1>
    </div>
    {#if isAdmin}
      <div class="hero-acts">
        <button class="btn" onclick={() => (formOpen = true)} title="The link customers use to ask you for a quote"><Icon name="link" size={16} />Website form</button>
        <button class="btn" onclick={() => (importOpen = true)}><Icon name="inbox" size={16} />Import</button>
        <button class="btn" onclick={() => fire('quickadd:lead')}><Icon name="plus" size={16} />Lead</button>
        <button class="btn p" onclick={() => fire('quickadd:quote')}><Icon name="plus" size={16} />New quote</button>
      </div>
    {/if}
  </header>

  {#if loading}
    <div class="card skel" aria-busy="true">Loading your pipeline…</div>
  {:else}
    {#if nudges.length}
      <section class="card nudge" aria-labelledby="nudge-h">
        <div class="head">
          <h2 id="nudge-h">Needs a nudge</h2>
          <span class="sub sm">{nudges.length} going cold</span>
        </div>
        <div class="nlist">
          {#each nudges as r (r.key)}
            <button class="nrow" onclick={() => openRow(r)}>
              <span class="av">{initials(r.name)}</span>
              <span class="grow"><b>{r.name}</b><span>{r.why}</span></span>
              {#if r.value}<span class="amt num">{money(r.value)}</span>{/if}
              <Icon name="chevron-right" size={16} />
            </button>
          {/each}
        </div>
      </section>
    {/if}

    <div class="tabs" role="tablist" aria-label="Pipeline stage">
      {#each columns as c (c.k)}
        <button role="tab" aria-selected={phoneCol === c.k} class:on={phoneCol === c.k} onclick={() => (phoneCol = c.k)}>
          {c.label}<em class="num">{c.rows.length}</em>
        </button>
      {/each}
    </div>

    <div class="board">
      {#each columns as c (c.k)}
        <section class="col" class:show={phoneCol === c.k} class:won={c.k === 'won'} aria-labelledby="col-{c.k}">
          <header>
            <div>
              <h2 id="col-{c.k}">{c.label} <em class="num">{c.rows.length}</em></h2>
              <span class="sub sm">{c.hint}</span>
            </div>
            <b class="num">{money(c.rows.reduce((s, r) => s + r.value, 0))}</b>
          </header>
          <div class="cards">
            {#each c.rows as r (r.key)}
              <button class="deal" class:cold={c.k === 'new' && (r.age ?? 0) >= 1} onclick={() => openRow(r)}>
                <span class="top">
                  <b>{r.name}</b>
                  {#if r.value}<span class="num">{money(r.value)}</span>{/if}
                </span>
                <span class="meta">
                  {#if r.viewed}<i class="dot"></i>{/if}{r.age != null ? `${r.what} · ${ageText(r.age)}` : r.what}
                </span>
              </button>
            {:else}
              <p class="empty">{c.k === 'won' ? 'No wins in the last 30 days yet.' : 'Nothing here.'}</p>
            {/each}
          </div>
        </section>
      {/each}
    </div>

    {#if wonValue}
      <p class="sub foot num">{money(wonValue)} won in the last 30 days.</p>
    {/if}
  {/if}
</div>

{#if isAdmin}<LeadImport bind:open={importOpen} /><LeadFormPanel bind:open={formOpen} onimport={() => (importOpen = true)} />{/if}

<style>
  .nudge { border-color: color-mix(in srgb, var(--v2-warn) 30%, var(--v2-line)); }
  .nlist { display: flex; flex-direction: column; }
  .nrow { display: flex; align-items: center; gap: 12px; padding: 12px 4px; border: 0; border-top: 1px solid var(--v2-line); background: none; font: inherit; color: var(--v2-ink); text-align: left; cursor: pointer; }
  .nrow:first-child { border-top: 0; }
  .nrow:hover { background: var(--v2-soft); }
  .nrow .grow { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .nrow .grow span { font-size: var(--t-sm); color: var(--v2-warn); }
  .nrow .amt { font-weight: 700; }

  .tabs { display: none; gap: 6px; overflow-x: auto; padding: 4px; background: var(--v2-soft); border: 1px solid var(--v2-line); border-radius: var(--r-lg); }
  .tabs button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 0; background: none; padding: 9px 10px; border-radius: var(--r-lg); font: inherit; font-size: 14px; font-weight: 600; color: var(--v2-mute); cursor: pointer; white-space: nowrap; }
  .tabs button.on { background: var(--v2-bg); color: var(--v2-ink); box-shadow: var(--v2-sh1); }
  .tabs em { font-style: normal; font-size: var(--t-label); color: var(--v2-mute); }

  .board { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .col { display: flex; flex-direction: column; gap: 10px; background: var(--v2-soft); border: 1px solid var(--v2-line); border-radius: var(--v2-r); padding: 14px; min-height: 260px; }
  .col.won { background: color-mix(in srgb, var(--v2-brand-soft) 55%, var(--v2-soft)); }
  .col > header { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; padding: 2px 2px 6px; }
  .col h2 { font-size: 15px; font-weight: 700; margin: 0; display: flex; align-items: center; gap: 6px; }
  .col h2 em { font-style: normal; font-size: var(--t-label); font-weight: 600; color: var(--v2-mute); background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: var(--r-pill); padding: 0 7px; }
  .col > header b { font-size: 15px; }
  .cards { display: flex; flex-direction: column; gap: 8px; }
  .deal { display: flex; flex-direction: column; gap: 4px; text-align: left; background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: var(--r-lg); padding: 12px 13px; font: inherit; color: var(--v2-ink); box-shadow: var(--v2-sh1); cursor: pointer; transition: transform .12s, box-shadow .2s; }
  .deal:hover { box-shadow: var(--v2-sh2); transform: translateY(-1px); }
  .deal.cold { border-color: color-mix(in srgb, var(--v2-warn) 40%, var(--v2-line)); }
  .deal .top { display: flex; justify-content: space-between; gap: 8px; }
  .deal .top b { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .deal .top span { font-weight: 700; font-size: 14px; }
  .deal .meta { font-size: var(--t-sm); color: var(--v2-mute); display: flex; align-items: center; gap: 6px; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--v2-brand); display: inline-block; }
  .empty { font-size: var(--t-sm); color: var(--v2-mute); padding: 18px 4px; text-align: center; margin: 0; }
  .foot { text-align: center; }

  @media (max-width: 1100px) { .board { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 720px) {
    .tabs { display: flex; }
    .board { grid-template-columns: minmax(0, 1fr); }
    .col { display: none; min-height: 0; }
    .col.show { display: flex; }
  }
</style>