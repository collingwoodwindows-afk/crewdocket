<script>
  // DRAFTS — every reply written but not sent, in one place.
  //
  // WHY THIS ROUTE EXISTS. The drafts surface was built as a tab inside a
  // campaign record: Campaigns -> open the campaign -> Drafts. Twenty-six
  // replies to real customers sat behind three taps on a screen you only
  // reach if you already know it is there, and the owner's verdict on trying
  // to find them was "I can't see the drafts". A thing you are supposed to
  // act on today does not live three levels inside a record you opened for
  // another reason.
  //
  // So it is a destination with an address. The campaign tab still works and
  // still owns "rebuild these from the replies" — that action belongs to a
  // campaign because it reads that campaign's replies. This screen owns the
  // other half: everything outstanding, from every campaign, in the order you
  // would work it, whether or not you remember which blast produced it.
  import { store } from '../lib/store.svelte.js';
  import { allDrafts } from '../lib/drafts.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  import DraftsPanel from '../lib/DraftsPanel.svelte';
  import EmptyState from '../lib/EmptyState.svelte';

  const rows = $derived(allDrafts());
  const ready = $derived(rows.filter((r) => String(r.body || '').trim()));
  const blank = $derived(rows.length - ready.length);

  // Which campaigns these came from, so the header can say where the work
  // originated without making the operator open each row to find out.
  const sources = $derived.by(() => {
    const seen = new Map();
    for (const r of rows) {
      if (!r.campaignId) continue;
      const prev = seen.get(r.campaignId);
      seen.set(r.campaignId, {
        id: r.campaignId,
        name: r.campaignName || 'Campaign',
        n: (prev?.n || 0) + 1
      });
    }
    return [...seen.values()];
  });
</script>

<div class="dr">
  <header class="dr-head">
    <div class="dr-id">
      <!-- Same identity stack as every other page: what kind of place this is,
           then its name. It was a lone bold title a size smaller than its
           neighbours'. -->
      <span class="eyebrow">Replies to send</span>
      <h1 class="dr-title">Drafts</h1>
      <p class="dr-lede">
        {#if rows.length === 0}
          Nothing waiting. Replies you write but don't send land here.
        {:else}
          <strong>{ready.length}</strong> ready to send{#if blank}, <strong>{blank}</strong> still to write{/if}.
          Read each one, then send it.
        {/if}
      </p>
    </div>
    {#if sources.length}
      <div class="dr-from">
        {#each sources as s (s.id)}
          <span class="dr-src">{s.name} <b>{s.n}</b></span>
        {/each}
      </div>
    {/if}
  </header>

  {#if rows.length === 0}
    <!-- The shared empty state, open on the canvas like every other page's —
         it was a dashed box of its own. -->
    <EmptyState
      icon="edit"
      title="No drafts right now"
      hint="After a campaign gets replies, open it and press Rebuild from replies to write an answer for everyone who came back. They collect here."
      actionLabel="Go to Comms"
      onaction={() => navigate('/comms')}
    />
  {:else}
    <DraftsPanel campaign={null} showSummary={false} />
  {/if}
</div>

<style>
  .dr {
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
    padding: var(--s-4);
    max-width: 900px;
    margin: 0 auto;
    width: 100%;
  }
  .dr-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .dr-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .dr-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--t-2xl);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.03em;
  }
  .dr-lede {
    margin: 4px 0 0;
    font-size: var(--t-sm);
    color: var(--ink-2);
    line-height: 1.5;
    max-width: 56ch;
  }
  .dr-lede strong { color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .dr-from { display: flex; gap: 6px; flex-wrap: wrap; }
  .dr-src {
    font-size: var(--t-xs);
    font-weight: 700;
    color: var(--ink-3);
    padding: 6px 10px;
    border-radius: var(--r-sm);
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--line);
  }
  .dr-src b { color: var(--ink-1); font-variant-numeric: tabular-nums; }


  @media (max-width: 560px) {
    /* THE PHONE GETS THE LIST, NOT THE FRAMING.
       Measured at 375x812 before this block: 323px of chrome above the first
       draft — 40% of the screen spent on a title, a two-line explainer, a
       source chip, a duplicated count and a button bar, for a list of six.
       Nested insets are what made the inbox unreadable at this width and this
       screen does not repeat the mistake. The title and the counts collapse
       onto one line; the explainer goes, because "read it, then send it" is
       what the send button already says. */
    .dr { padding: var(--s-2); gap: var(--s-2); }
    .dr-head { gap: var(--s-1); }
    .dr-title { font-size: var(--t-xl); }
    .dr-lede { margin-top: 2px; font-size: var(--t-xs); }
    /* Which campaign these came from is context, not a decision. It is worth
       a line on a laptop and is not worth one here. */
    .dr-from { display: none; }
  }
</style>
