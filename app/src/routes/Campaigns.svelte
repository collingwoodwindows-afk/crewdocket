<script>
  // CAMPAIGNS — every blast this business has sent, at an address.
  //
  // WHY THIS ROUTE EXISTS. The campaign record was the only major object in
  // the app with no list page. There were three doors into a blast and every
  // one of them was a side entrance: the FAB's "New campaign", cmd-K, and a
  // History TAB buried inside the composer modal — so "what did we send in
  // February, and did anyone answer" required opening a compose screen you
  // did not want, then finding a tab. CampaignDrill, the screen that actually
  // answers the question, could only be reached by knowing a campaign id.
  //
  // So this is the front door: the records, newest first, with the one figure
  // a list of blasts exists to show beside each — how many people came back.
  //
  // WHAT IT DOES NOT DO, on purpose. Nothing sends from here. There is no
  // scheduler, no re-send, no "run it again" button: a mass text is the one
  // action in this app that cannot be taken back, and the composer owns the
  // arming ritual (typed head count, send lease, per-recipient claim) that
  // makes pressing it safe. This page opens records and opens the composer.
  import { onMount } from 'svelte';
  import { store, canManage } from '../lib/store.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  // ONE row about one campaign, shared with the composer's History tab so the
  // status ladder cannot mean two things on two screens. replyTally is the
  // same walk the drill's What-came-back tab counts with.
  import { campaignRowFacts, replyTally } from '../lib/campaigns.svelte.js';
  import { openCampaign } from '../lib/drills.svelte.js';
  // replyTally resolves each recipient to their thread, so the count is zero
  // until the thread feed is live. Idempotent; the sandbox seeds conversations.
  import { startThreadsSubscription, inAppTexting } from '../lib/comms.svelte.js';
  import Icon from '../lib/Icon.svelte';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import EmptyState from '../lib/EmptyState.svelte';

  // ── ROLE GUARD ────────────────────────────────────────────────────────
  // A campaign record names every person on the roster, their number and
  // whether the message reached them. That is the whole book in one list, and
  // it is an operator's screen, not a cleaner's.
  onMount(() => {
    if (!canManage()) navigate('/dashboard');
  });

  $effect(() => { startThreadsSubscription(); });

  let q = $state('');
  let filter = $state('all'); // all | sent | draft | attention

  // The array is already newest-first (saveCampaignRecord unshifts and caps
  // at MAX_CAMPAIGNS), and History reads it in the same order. Re-sorting
  // here would be a second opinion about the same list.
  const rows = $derived.by(() =>
    (store.campaigns || []).map((c) => {
      const f = campaignRowFacts(c);
      // A draft has no send stamp, so there is nothing for a reply to be
      // "after" — skip the walk rather than counting zero the slow way.
      const replied = f.status === 'draft' ? 0 : (replyTally(c).replies || 0);
      return { c, f, replied };
    })
  );

  // "Attention" is the honest bucket: a run that never finished, and a run
  // that finished with people it could not reach. Both are work; a clean
  // send is not.
  const needsWork = (r) => r.f.status === 'sending' || r.f.failed > 0;

  const counts = $derived({
    all: rows.length,
    sent: rows.filter((r) => r.f.status === 'sent' || r.f.status === 'partial').length,
    draft: rows.filter((r) => r.f.status === 'draft').length,
    attention: rows.filter(needsWork).length
  });

  const filtered = $derived.by(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter === 'sent' && r.f.status !== 'sent' && r.f.status !== 'partial') return false;
      if (filter === 'draft' && r.f.status !== 'draft') return false;
      if (filter === 'attention' && !needsWork(r)) return false;
      if (!needle) return true;
      return (r.f.name + ' ' + r.f.audienceLabel + ' ' + r.f.body).toLowerCase().includes(needle);
    });
  });
  const isNarrowed = $derived(filter !== 'all' || !!q.trim());

  // Headline numbers over the whole history, not the filtered view: they are
  // the shape of the programme, and a figure that moves when you type in a
  // search box is not a headline.
  const totals = $derived.by(() => {
    let sent = 0;
    let failed = 0;
    let replied = 0;
    for (const r of rows) {
      sent += r.f.sent;
      failed += r.f.failed;
      replied += r.replied;
    }
    return {
      sent,
      failed,
      replied,
      rate: sent > 0 ? Math.min(100, Math.round((replied / sent) * 100)) : 0
    };
  });

  // The composer is a modal mounted by QuickAdds and opened by a global
  // event — the same door the FAB and cmd-K use. This page does not own it.
  function newCampaign() {
    window.dispatchEvent(new CustomEvent('bulksms:open'));
  }

  const STATUS_WORD = {
    draft: 'Draft',
    sending: 'Interrupted',
    partial: 'Some failed',
    sent: 'Sent'
  };
  const STATUS_TONE = {
    draft: 'muted',
    sending: 'amber',
    partial: 'amber',
    sent: 'green'
  };
</script>

<div class="bento">

  <!-- ───────── COMMAND BAND ─────────
       Same rhythm as Jobs / Invoices / Quotes: identity row, then the
       headline numbers on one hairline-divided instrument, then the one
       control bar. The only primary action on the page opens the composer. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="cmd-id">
        <span class="eyebrow">Mass texting</span>
        <h1 class="cmd-title">Campaigns</h1>
        <p class="cmd-sub">
          {#if rows.length === 0}
            Nothing sent yet. A campaign is a named blast with a send record.
          {:else}
            <span class="nw">{counts.all} on record</span>{#if counts.draft}{' · '}<span class="nw">{counts.draft} draft{counts.draft === 1 ? '' : 's'}</span>{/if}{#if counts.attention}{' · '}<span class="nw">{counts.attention} needing a look</span>{/if}
          {/if}
        </p>
      </div>
      <!-- With nothing on record the empty state below carries the one
           New campaign; a second in the header was the same verb twice. -->
      <div class="cmd-actions" class:is-empty={rows.length === 0}>
        <button class="new-btn" type="button" onclick={newCampaign}>
          <Icon name="plus" size={15} />
          <span>New campaign</span>
        </button>
      </div>
    </div>

    {#if rows.length > 0}
      <!-- Three figures, no doors: none of them narrows the list to something
           a chip below does not already say, and a metric that looks
           clickable and is not is a lie about the vocabulary. -->
      <div class="cmd-metrics cmp-metrics">
        <!-- "Sent" here means THE LINE ACCEPTED IT, which is a statement about
             an API call and not about a phone. Whether it arrived is a
             delivery receipt, and that answer lives on the record's own
             screen — so this label says accepted and the drill says reached.
             Calling this "delivered" is the exact lie the delivery loop was
             built to end. -->
        <div class="cmd-metric cmd-metric-static">
          <Metric label="Texts accepted" value={String(totals.sent)}
            sub={totals.failed ? `${totals.failed} refused at the door` : 'none refused'} />
        </div>
        <div class="cmd-metric cmd-metric-static">
          <Metric label="Came back" value={String(totals.replied)}
            sub={totals.sent > 0 ? `${totals.rate}% of everyone texted` : 'nothing sent yet'} />
        </div>
        <div class="cmd-metric cmd-metric-static">
          <Metric label="Blasts on record" value={String(counts.all)}
            sub="oldest ones drop off as new ones land" />
        </div>
      </div>

      <div class="cmd-controls">
        <label class="cmd-search">
          <Icon name="search" size={15} />
          <input
            type="search"
            bind:value={q}
            placeholder="Search campaigns, audiences, wording…"
            aria-label="Search campaigns"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            enterkeyhint="search"
          />
        </label>
        <div class="pills" role="group" aria-label="Filter campaigns">
          <button class="pill" type="button" class:active={filter === 'all'} aria-pressed={filter === 'all'} onclick={() => filter = 'all'}>
            All <span class="pill-count">{counts.all}</span>
          </button>
          <button class="pill" type="button" class:active={filter === 'sent'} aria-pressed={filter === 'sent'} onclick={() => filter = 'sent'}>
            Sent <span class="pill-count">{counts.sent}</span>
          </button>
          <button class="pill" type="button" class:active={filter === 'draft'} aria-pressed={filter === 'draft'} onclick={() => filter = 'draft'}>
            Drafts <span class="pill-count">{counts.draft}</span>
          </button>
          <button
            class="pill"
            type="button"
            class:active={filter === 'attention'}
            class:warn={counts.attention > 0}
            aria-pressed={filter === 'attention'}
            onclick={() => filter = 'attention'}
          >
            Needs a look <span class="pill-count">{counts.attention}</span>
          </button>
        </div>
      </div>
    {/if}
  </section>

  <Panel span={12}>
    {#snippet header()}
      <!-- No history, no "0 campaigns" heading over the empty state that
           already says so (Panel hides an empty header row). -->
      {#if rows.length}
        <div class="phead">
          <span class="eyebrow">Send history</span>
          <h2 class="phead-title">{filtered.length} campaign{filtered.length === 1 ? '' : 's'}</h2>
        </div>
        <span class="phead-meta">newest first</span>
      {/if}
    {/snippet}

    {#if rows.length === 0}
      <EmptyState
        icon="send"
        title="No campaigns yet"
        hint="A campaign is a templated text to a named audience — seasonal offers, a weather warning, a win-back. Every blast lands here with its full send record: who got it, what came back, and what it booked."
        actionLabel="New campaign"
        onaction={newCampaign}
        footnote={inAppTexting() ? '' : "Sending a campaign needs your business texting number, which isn't set up yet — you can plan and save one now."}
      />
    {:else if filtered.length === 0}
      <EmptyState
        icon="search"
        kind="filtered"
        title="Nothing matches"
        hint="No campaign matches that search and filter."
        actionLabel="Clear it"
        onaction={() => { q = ''; filter = 'all'; }}
      />
    {:else}
      <ul class="cmp-list">
        {#each filtered as r (r.c.id)}
          <li class="cmp-li">
            <button
              class="cmp-row"
              type="button"
              onclick={() => openCampaign(r.c.id)}
              title="Open the send record — roster, replies, bookings"
            >
              <span class="cmp-dot" data-tone={STATUS_TONE[r.f.status]} aria-hidden="true"></span>
              <span class="cmp-main">
                <span class="cmp-top">
                  <span class="cmp-name">{r.f.name}</span>
                  <span class="cmp-state">{STATUS_WORD[r.f.status]}</span>
                </span>
                <span class="cmp-meta">
                  {r.f.audienceLabel}{#if r.f.when}{' · '}{r.f.when}{/if}{#if r.f.by}{' · '}by {r.f.by}{/if}
                </span>
                <span class="cmp-body">{r.f.body}</span>
              </span>
              <span class="cmp-figs">
                <!-- The one figure a list of blasts exists to show. Ink, not
                     a rate: a percentage of a roster you cannot see from
                     here is a number nobody can check. -->
                <span class="cmp-replied num">{r.replied}</span>
                <span class="cmp-replied-l">replied</span>
                <span class="cmp-sent num">
                  {#if r.f.status === 'draft'}
                    not sent
                  {:else if r.f.status === 'sending'}
                    {r.f.attempted} of {r.f.total}
                  {:else}
                    {r.f.sent} sent{#if r.f.failed}{' · '}{r.f.failed} failed{/if}
                  {/if}
                </span>
              </span>
              <span class="cmp-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
            </button>
          </li>
        {/each}
      </ul>

      <div class="list-foot">
        <span class="foot-label">
          {isNarrowed ? 'Filtered · ' : ''}{filtered.length} campaign{filtered.length === 1 ? '' : 's'}
        </span>
        <span class="foot-sum">{filtered.reduce((s, r) => s + r.replied, 0)} replied</span>
      </div>
    {/if}
  </Panel>

</div>

<style>
  /* Three metrics, not four: the quartet grid would leave a hole. */
  .cmp-metrics { grid-template-columns: repeat(3, 1fr); }

  .cmd-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .cmd-title {
    font-family: var(--font-display);
    font-size: var(--t-2xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    color: var(--ink-0);
    margin: 0;
  }
  .cmd-sub { margin: 0; font-size: var(--t-sm); color: var(--ink-2); }
  .nw { white-space: nowrap; }
  .cmd-actions { display: flex; align-items: center; gap: var(--s-3); flex-shrink: 0; }
  /* Primary action — the identical block Jobs, Invoices, Quotes and Leads
     ship. --accent-solid, not --cwc-cobalt: this fill carries a white label
     and only the solid rung clears AA. Hover/press are their own solid rungs,
     guarded behind (hover: hover) — filter:brightness on a fill already at
     the contrast floor pushes it under. */
  .new-btn {
    appearance: none;
    display: inline-flex; align-items: center; gap: 7px;
    height: 44px;
    padding: 0 18px;
    border-radius: var(--r-md);
    border: 1px solid var(--accent-edge);
    background: var(--accent-solid);
    color: #fff;
    font: inherit; font-size: var(--t-sm); font-weight: 600;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(0,0,0,0.35);
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .new-btn:hover { background: var(--accent-solid-hover); }
  }
  .new-btn:active { background: var(--accent-solid-press); transition-duration: 0s; }

  /* ── The list ──
     Four rails: state dot · what it was · the figures · the way in. One
     hairline between rows, no box, no tint. */
  .cmp-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .cmp-li { border-bottom: 1px solid var(--panel-line); }
  .cmp-li:last-child { border-bottom: none; }
  .cmp-row {
    appearance: none;
    width: 100%;
    display: grid;
    grid-template-columns: 8px minmax(0, 1fr) auto 16px;
    gap: var(--s-3);
    align-items: center;
    text-align: left;
    background: none;
    border: none;
    padding: var(--s-3) var(--s-2);
    font: inherit;
    color: inherit;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .cmp-row:hover { background: var(--fill-hover); }
  .cmp-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  /* Tone is a dot. The state word beside the name stays ink. */
  .cmp-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); }
  .cmp-dot[data-tone="green"] { background: var(--green); }
  .cmp-dot[data-tone="amber"] { background: var(--amber); }
  .cmp-dot[data-tone="muted"] { background: var(--ink-4); }

  .cmp-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .cmp-top { display: flex; align-items: baseline; gap: var(--s-2); min-width: 0; flex-wrap: wrap; }
  .cmp-name {
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
  }
  .cmp-state { font-size: var(--t-xs); font-weight: 600; color: var(--ink-2); flex: none; }
  .cmp-meta { font-size: var(--t-xs); color: var(--ink-3); }
  .cmp-body {
    font-size: var(--t-xs); color: var(--ink-2);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
  }

  .cmp-figs {
    display: grid;
    grid-template-columns: auto auto;
    column-gap: 5px;
    align-items: baseline;
    justify-items: end;
    text-align: right;
    flex: none;
  }
  .cmp-replied {
    font-size: var(--t-md); font-weight: 600; color: var(--ink-0);
    letter-spacing: -0.02em;
  }
  .cmp-replied-l { font-size: var(--t-xs); color: var(--ink-3); }
  .cmp-sent {
    grid-column: 1 / -1;
    font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap;
  }
  .cmp-go { color: var(--ink-4); display: inline-flex; justify-content: flex-end; }

  @media (max-width: 720px) {
    .cmp-metrics { grid-template-columns: 1fr 1fr; row-gap: var(--s-4); }
  }
  .cmd-actions.is-empty { display: none; }
  @media (max-width: 560px) {
    .cmp-metrics { grid-template-columns: 1fr; }
    /* A compact button, not a full-width slab under the title. */
    .new-btn { justify-content: center; min-height: 44px; }
    .cmd-actions { width: 100%; }
    /* The body preview is the first thing to go on a phone: the name, the
       audience and the two figures are what the row is for. */
    .cmp-body { display: none; }
    .cmp-row { grid-template-columns: 8px minmax(0, 1fr) auto; padding: var(--s-3) 0; min-height: 44px; }
    .cmp-go { display: none; }
  }
  /* Every row is a 44px target on touch regardless of viewport width. */
  @media (hover: none), (any-pointer: coarse) {
    .cmp-row { min-height: 44px; }
    .cmp-row:hover { background: none; }
    .cmp-row:active { background: var(--fill-hover); }
    .new-btn { min-height: 44px; }
  }
</style>
