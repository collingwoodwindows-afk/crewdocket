<script>
  // WHAT CAME BACK — the answers to an interest check, counted, and then
  // turned into the list you actually work.
  //
  // A campaign that asks "Reply SNOW, LIGHTS or BOTH" exists to produce ONE
  // number: how many people want each thing. Before this panel the app could
  // say "47 replied" and nothing more, which meant opening 200 threads by hand
  // to get it. The keywords are read out of the campaign's own body
  // (askedKeywords), so nothing here needs configuring and the tally can never
  // drift from what the message actually asked.
  //
  // DEMAND vs COUNT, and why both are shown. `count` is how many people typed
  // that exact word. `demand` folds BOTH into each other keyword, because a
  // person who answered BOTH is a yes for snow AND a yes for lights — and the
  // go/no-go decision turns on demand, not on which word they happened to use.
  //
  // Anything that replied without a keyword lands in "Needs a look" rather
  // than being counted as a no. A reply the parser cannot read is a person who
  // answered, and the operator gets to decide what it meant.
  //
  // ── THE ROWS ARE A QUOTING LIST, NOT A REPORT ────────────────────────────
  // Nine people said SNOW. What happens next is Sam standing in a driveway
  // with a phone, pricing single vs double against serviceFacts. That job
  // needs four things this panel used to withhold:
  //
  //   ADDRESS   — you cannot price a driveway you cannot find, and "is this
  //               the one on Hurontario" was a second app and a second search.
  //   WHO       — an existing client is a repeat sale off a known address; a
  //               lead is a stranger. Identical rows for both is the fastest
  //               way to quote a stranger like a regular.
  //   OWED      — selling more work to somebody sitting on an unpaid invoice
  //               is the call you want to make KNOWINGLY, or not at all.
  //   WHEN      — a reply from twenty minutes ago and one from six days ago
  //               are different phone calls.
  //
  // ── AND IT IS A LIST YOU PUT DOWN ────────────────────────────────────────
  // Nobody calls nine people in one sitting. Six calls in, the phone rings,
  // and the list had no memory of the six — so the tenth call was to somebody
  // already spoken to. Each row now carries a WORKED mark, kept per campaign
  // in this device's localStorage. Deliberately local: it is one operator's
  // progress through one afternoon, not a fact about the customer, and it must
  // never write to a client record or cost a Firestore round trip mid-call.
  //
  // ── AND IT SAYS WHAT IT CANNOT SEE ───────────────────────────────────────
  // The engine's honest limit, documented in campaigns.svelte.js: the only
  // text available for every recipient at once is `thread.lastMsgPreview` —
  // the NEWEST message on the thread, whichever way it went. Two consequences,
  // and both used to be silent:
  //
  //   1. Somebody who answered SNOW and then texted again about something else
  //      reads as unclear. That is an UNDER-count, and it lands in "Needs a
  //      look" where it belongs — but only if the operator knows to look.
  //   2. If WE spoke last, the words on the row are OURS. A quote that says
  //      "snow is $60 for a single driveway" contains the keyword, so it can
  //      be counted as demand. That is an OVER-count, and it is the same shape
  //      of error that inflated the first winter check from seven to fourteen.
  //
  // Both are stated on the screen, at the number they affect, rather than
  // being left in a comment. A tally that quietly mis-states demand is worse
  // than no tally, because a go/no-go gets made on it.
  import { untrack } from 'svelte';
  import { replyTally } from './campaigns.svelte.js';
  import { mapsUrl } from './maps.js';
  // The partition the Drafts tab writes from. Imported so the count on the
  // "Write N replies" button below is the count of rows that tab will show —
  // two screens counting one population two ways is how a chip starts lying.
  import { replyDraftPlan } from './drafts.svelte.js';
  import { markKey, loadWorked, saveWorked } from './workedMarks.js';
  import { comms, formatPhone } from './comms.svelte.js';
  import { openClient, openLead } from './drills.svelte.js';
  import { store } from './store.svelte.js';
  import { invoiceBalance, money, timeAgo, invoiceDue } from './format.js';
  import { isInvoicePaid } from './pay.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';

  let {
    campaign = null,
    // The drill owns routing: it has to CLOSE the modal before the app
    // navigates, and a panel that navigates out from underneath its own open
    // sheet leaves the drill floating over the Comms inbox. Falls back to a
    // plain hash jump so the component still works if mounted anywhere else.
    ontext = null,
    // ── THE BRIDGE OUT OF THIS SCREEN ────────────────────────────────────
    // Nine people said SNOW. Answering those nine used to be five gestures:
    // notice there is a third tab, switch to it, read an empty screen, find a
    // button called "Rebuild from replies", press it, then hunt the nine out
    // of the twenty-six rows it produced. This panel already knows exactly
    // which rows are on screen — that is what the filter chips are for — so it
    // hands them over and the drill writes the drafts and moves the tab.
    // The drill owns the write for the same reason it owns the routing: the
    // tab strip is its state, and a panel that writes and cannot navigate
    // leaves the operator on a tally with a toast about a screen elsewhere.
    onwrite = null
  } = $props();

  const tally = $derived(campaign ? replyTally(campaign) : null);
  const asked = $derived(tally?.asked || []);
  // 'all' | keyword | 'declined' | 'unclear'
  let filter = $state('all');
  let hideWorked = $state(false);

  // ── WORKED MARKS ────────────────────────────────────────────────────────
  // { rowKey: markedAtMs }. One localStorage entry per campaign so a finished
  // list can be dropped in one removeItem rather than pruned out of a blob,
  // and so two campaigns worked in the same week never share state.
  // The key format and the storage moved to workedMarks.js so the Drafts tab
  // can write the SAME mark when it sends someone their answer. It used to be
  // private to this component, which meant a finished 26-message texting run
  // left this list still reading "26 still to call".
  let worked = $state({});

  const rowKey = (r) => markKey(r.kind, r.id, r.threadId);

  // Reset EVERYTHING per campaign — filter, hide toggle and the marks.
  //
  // TWO GUARDS, and both are load-bearing. `untrack`, because reading `worked`
  // here to write it would re-run the load on every tap and wipe the mark just
  // made. And `loadedFor` — a plain let, deliberately not $state — because the
  // `campaign` prop is a fresh object every time the record is patched, and a
  // live blast patches it every tenth send while delivery receipts land on top.
  // Without the id check, an operator filtered to SNOW eight calls deep would
  // be thrown back to "All replies" by a receipt arriving in the background.
  let loadedFor = null;
  $effect(() => {
    const id = campaign?.id ?? null;
    untrack(() => {
      if (id === loadedFor) return;
      loadedFor = id;
      filter = 'all';
      hideWorked = false;
      worked = {};
      if (id == null) return;
      // Reloaded on every mount, not just on a campaign change — and this tab
      // is destroyed and rebuilt when the operator switches to Drafts and
      // back, so sends made over there are already reflected when they return.
      worked = loadWorked(id);
    });
  });

  function persistWorked() {
    saveWorked(campaign?.id ?? null, worked);
  }

  function toggleWorked(r) {
    const k = rowKey(r);
    if (worked[k]) {
      const next = { ...worked };
      delete next[k];
      worked = next;
    } else {
      worked = { ...worked, [k]: Date.now() };
    }
    persistWorked();
  }

  function clearWorked() {
    worked = {};
    persistWorked();
    toast.info('Cleared the worked marks on this list.');
  }

  // ── THE JOIN: a tally row plus everything needed to price the job ────────
  const clientById = $derived(new Map((store.clients || []).map(c => [c.id, c])));
  const leadById   = $derived(new Map((store.leads || []).map(l => [l.id, l])));
  const threadById = $derived(new Map((comms.threads || []).map(t => [t.id, t])));

  // Unpaid money per client. Same rule as the chase queue and the AR figures:
  // invoiceDue() (the stamped grand, else total + HST) over every invoice not
  // marked paid. Legacy rows carry a string clientId, hence the coercion — a
  // missed lookup here would quietly print "owes nothing" over a real debt.
  const owedByClient = $derived.by(() => {
    const m = new Map();
    for (const inv of (store.invoices || [])) {
      if (isInvoicePaid(inv)) continue;
      const due = invoiceBalance(inv);
      if (!(due > 0)) continue;
      const cid = inv.clientId == null ? null : Number(inv.clientId);
      if (cid == null || Number.isNaN(cid)) continue;
      m.set(cid, (m.get(cid) || 0) + due);
    }
    return m;
  });

  function enrich(r) {
    const isLead = r.kind === 'lead';
    const rec = isLead ? leadById.get(r.id) : clientById.get(r.id);
    const th = threadById.get(r.threadId) || null;
    return {
      ...r,
      key: rowKey(r),
      isLead,
      gone: !rec,
      address: rec?.address || '',
      leadStatus: isLead ? (rec?.status || '') : '',
      owed: isLead ? 0 : (owedByClient.get(Number(r.id)) || 0),
      // WHOSE WORDS ARE ON THIS ROW. `text` is the thread's newest message
      // whichever direction it went, so an outbound last message means the
      // quote below is ours and the keyword match on it is ours too.
      ourWordsLast: th ? th.lastMsgDirection === 'out' : false,
      worked: !!worked[rowKey(r)]
    };
  }

  const shown = $derived.by(() => {
    if (!tally) return [];
    const base = filter === 'all' ? tally.rows : (tally.buckets[filter] || []);
    return base.map(enrich);
  });
  const visible = $derived(hideWorked ? shown.filter(r => !r.worked) : shown);
  const workedCount = $derived(shown.filter(r => r.worked).length);
  const anyWorked = $derived(Object.keys(worked).length > 0);

  // Rows we answered after they wrote, so the newest message on the thread is
  // ours and their actual words are not in the preview.
  //
  // replyTally no longer keyword-matches these — a blast body of ours ending
  // "Reply SNOW, LIGHTS or BOTH" quoted back in a preview used to register as
  // all three — so they are already OUT of the demand tiles rather than
  // silently inflating them. What is left is a worklist: somebody replied,
  // nobody can see what they said from here, and the thread has to be opened.
  const unread = $derived(
    (tally?.rows || []).map(enrich).filter(r => r.ourWordsLast)
  );

  // ── WHAT ANSWERING THIS LIST WOULD ACTUALLY WRITE ───────────────────────
  // Read through drafts.svelte.js so the number on this button is the number
  // of rows that appear on the Drafts tab when it is pressed. The two tabs
  // describe the same people; the only way they can never print two different
  // answers is to partition through one function, and this is it.
  //
  // SCOPED TO WHAT IS ON SCREEN — filter and hide-worked included — which is
  // the same rule Copy list follows. "Write the 9" from the SNOW tile means
  // those nine, not everybody who replied.
  const writePlan = $derived(campaign && onwrite ? replyDraftPlan(campaign, visible) : null);
  const writeLabel = $derived.by(() => {
    if (!writePlan) return '';
    const n = writePlan.write.length;
    if (n > 0) return `Write ${n} ${n === 1 ? 'reply' : 'replies'}`;
    if (writePlan.refresh.length) return `Open ${writePlan.refresh.length === 1 ? 'the draft' : 'the drafts'}`;
    return '';
  });
  // Why it is dark, in words, because a disabled control with no reason reads
  // as a broken one. Every branch here is a real state of this list.
  const writeWhy = $derived.by(() => {
    if (!writePlan) return '';
    if (writePlan.write.length) return `Writes an answer for each of the ${writePlan.write.length} and takes you to them. Nothing sends until you press send on it.`;
    if (writePlan.refresh.length) return 'Everyone here already has a draft written — this opens them.';
    if (writePlan.edited.length) return 'You have edited the drafts for these people. Edited drafts are never overwritten, so there is nothing to write.';
    if (writePlan.answered.length) return 'Everyone here has already had an answer from you since they replied.';
    if (writePlan.blocked.length) return 'Everyone here has texts turned off — call them instead.';
    return 'Nothing to write for this list.';
  });

  const filterLabel = $derived(
    filter === 'all' ? 'All replies'
    : filter === 'unclear' ? 'Needs a look'
    : filter === 'declined' ? 'Said no'
    : filter
  );

  const digits = (p) => String(p || '').replace(/[^0-9]/g, '');
  const telHref = (p) => { const d = digits(p); return d.length === 10 ? '+1' + d : (d ? '+' + d : ''); };
  const mapHref = (a) => mapsUrl(a);
  const when = (ms) => (ms ? timeAgo(new Date(ms)) : '');

  function openThread(r) {
    if (ontext) { ontext(r); return; }
    if (!r?.threadId) return;
    location.hash = '#/comms?t=' + encodeURIComponent(r.threadId);
  }

  function openRecord(r) {
    if (r.gone) { toast.info('That record has been deleted — the conversation is still there.'); return; }
    if (r.isLead) openLead(r.id); else openClient(r.id);
  }

  // The list a quote run is actually worked from — and it is the list ON
  // SCREEN, filter and hide-worked included, so what gets pasted into notes
  // is what was being looked at. ASCII only: this text ends up in a message
  // often enough that a curly quote here becomes a halved SMS somewhere else.
  async function copyList() {
    const rows = visible;
    if (!rows.length) { toast.info('Nothing in this list to copy.'); return; }
    const text = [
      filterLabel + ' - ' + rows.length + (rows.length === 1 ? ' person' : ' people'),
      ...rows.map(r => {
        const bits = [r.name, formatPhone(r.phone) || r.phone];
        if (r.address) bits.push(r.address);
        if (r.isLead) bits.push('lead');
        if (r.owed > 0) bits.push('owes ' + money(r.owed));
        bits.push('"' + String(r.text || '').replace(/[""]/g, '"') + '"');
        return '- ' + bits.join('  ');
      })
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${rows.length} ${rows.length === 1 ? 'reply' : 'replies'}`);
    } catch {
      toast.error('Could not copy — your browser blocked it.');
    }
  }
</script>

{#if !tally || asked.length === 0}
  <p class="cr-none">
    This campaign didn't ask for a keyword reply, so there's nothing to tally.
    Replies still land in the Comms inbox.
  </p>
{:else}
  <div class="cr">
    <!-- THE DECISION NUMBERS. Demand first and biggest: it is the figure the
         go/no-go actually turns on. -->
    <div class="cr-demand">
      {#each asked.filter(k => k !== 'BOTH') as k (k)}
        <button class="cr-tile" class:on={filter === k} type="button" onclick={() => filter = filter === k ? 'all' : k}>
          <span class="cr-tile-n">{tally.demand[k] ?? 0}</span>
          <span class="cr-tile-k">{k}</span>
          <span class="cr-tile-sub">
            {tally.counts[k] ?? 0} said {k}{#if asked.includes('BOTH')}{' · '}{tally.counts.BOTH ?? 0} said both{/if}
          </span>
        </button>
      {/each}
    </div>

    <!-- THE OVER-COUNT, NAMED. Sits directly under the tiles because that is
         the number it affects. -->
    {#if unread.length > 0}
      <p class="cr-warn">
        <Icon name="flag" size={12} />
        <span>
          On <b>{unread.length}</b> of these you answered after they wrote, so the newest
          message is one <b>you</b> sent and their words aren't in the preview. They're
          counted as replies but not as demand, and they're tagged
          <em>your words</em> below — open {unread.length === 1 ? 'it' : 'them'} to read
          what they actually said.
        </span>
      </p>
    {/if}

    <div class="cr-bar">
      <span class="cr-chips">
        <button class="cr-chip" class:on={filter === 'all'} type="button" onclick={() => filter = 'all'}>
          All replies <b>{tally.replies}</b>
        </button>
        {#if asked.includes('BOTH')}
          <button class="cr-chip" class:on={filter === 'BOTH'} type="button" onclick={() => filter = 'BOTH'}>
            Both <b>{tally.counts.BOTH ?? 0}</b>
          </button>
        {/if}
        {#if (tally.counts.declined ?? 0) > 0}
          <button class="cr-chip" class:on={filter === 'declined'} type="button" onclick={() => filter = 'declined'}>
            Said no <b>{tally.counts.declined}</b>
          </button>
        {/if}
        {#if (tally.counts.unclear ?? 0) > 0}
          <button class="cr-chip cr-chip-warn" class:on={filter === 'unclear'} type="button" onclick={() => filter = 'unclear'}>
            Needs a look <b>{tally.counts.unclear}</b>
          </button>
        {/if}
      </span>
      <span class="cr-baracts">
        <!-- THE NEXT THING YOU DO WITH THIS SCREEN, on the screen. A tally is
             a means, not an end: reading "9 want snow" is worth nothing until
             those nine have been answered, and until now the route there was
             a tab most people never noticed. The list this writes for is the
             list being looked at, filters and all. -->
        {#if writeLabel}
          <button class="cr-write" type="button" onclick={() => onwrite(visible)} title={writeWhy}>
            <Icon name="edit" size={12} /> {writeLabel}
          </button>
        {:else if writePlan}
          <span class="cr-writeoff">{writeWhy}</span>
        {/if}
        <button class="cr-copy" type="button" onclick={copyList}>
          <Icon name="copy" size={12} /> Copy list
        </button>
      </span>
    </div>

    <!-- PROGRESS. Not a bar: a sentence with the two numbers that matter and
         the control that acts on them. Six calls in, this is the line that
         makes the list safe to put down. -->
    {#if shown.length > 0}
      <div class="cr-prog">
        <span class="cr-prog-t">
          {#if workedCount === 0}
            <b class="num">{shown.length}</b> to work through — tick each one off as you call.
          {:else if workedCount === shown.length}
            <Icon name="check-circle" size={12} /> All <b class="num">{shown.length}</b> worked.
          {:else}
            <b class="num">{workedCount}</b> of <b class="num">{shown.length}</b> worked ·
            <b class="num">{shown.length - workedCount}</b> still to call
          {/if}
        </span>
        {#if workedCount > 0}
          <span class="cr-prog-acts">
            <button class="cr-mini" class:on={hideWorked} type="button" aria-pressed={hideWorked}
                    onclick={() => hideWorked = !hideWorked}>
              {hideWorked ? 'Show worked' : 'Hide worked'}
            </button>
            {#if anyWorked}
              <button class="cr-mini" type="button" onclick={clearWorked}>Clear marks</button>
            {/if}
          </span>
        {/if}
      </div>
      <p class="cr-prog-note">Ticks are kept on this device only, so they don't touch anyone's record.</p>
    {/if}

    <!-- BUCKET NOTES. Each of these is a statement about what the tally can
         and cannot know, shown at the bucket it applies to. -->
    {#if filter === 'unclear'}
      <p class="cr-note">
        These people answered and the newest message on their thread has none of
        the words we asked for. That includes <b>anyone who answered properly and
        then texted again about something else</b> — the tally only ever sees the
        latest message, so their answer is no longer visible to it. Open the
        conversation to read what they actually said; they are not a no.
      </p>
    {:else if filter === 'declined'}
      <p class="cr-note">
        Read as a no from the words used ("have someone already", "not
        interested"), so they're held out of the demand numbers even when the
        keyword is in there. If one of these is really a yes, open it — the
        count above is the one that gets decided on.
      </p>
    {/if}

    {#if visible.length === 0}
      <p class="cr-none">
        {#if tally.replies === 0}
          Nothing back yet. Replies show up here as they land, and the demand
          numbers move with them.
        {:else if hideWorked && shown.length > 0}
          Every one of these has been worked.
          <button class="cr-inline-link" type="button" onclick={() => hideWorked = false}>Show them again →</button>
        {:else}
          Nobody in this bucket.
          <button class="cr-inline-link" type="button" onclick={() => filter = 'all'}>Back to all {tally.replies} replies →</button>
        {/if}
      </p>
    {:else}
      <ul class="cr-list">
        {#each visible as r (r.key)}
          <li class="cr-row" class:done={r.worked}>
            <button
              class="cr-mark"
              type="button"
              aria-pressed={r.worked}
              onclick={() => toggleWorked(r)}
              title={r.worked ? 'Worked — tap to un-tick' : 'Mark this one worked'}
            >
              <span class="cr-box" class:on={r.worked}>
                {#if r.worked}<Icon name="check" size={12} />{/if}
              </span>
              <span class="sr-only">{r.worked ? 'Worked' : 'Mark worked'}: {r.name}</span>
            </button>

            <div class="cr-main">
              <div class="cr-top">
                <button class="cr-name" type="button" onclick={() => openRecord(r)}
                        title={r.gone ? 'This record has been deleted' : (r.isLead ? 'Open lead' : 'Open client')}>
                  {r.name}
                </button>
                {#each r.hits as h (h)}<span class="cr-tag">{h}</span>{/each}
                {#if r.hits.length === 0 && !r.declined}<span class="cr-tag cr-tag-quiet">No keyword</span>{/if}
                {#if r.declined}<span class="cr-tag cr-tag-quiet">Said no</span>{/if}
                {#if r.isLead}<span class="cr-tag cr-tag-quiet">Lead{r.leadStatus ? ' · ' + r.leadStatus : ''}</span>{/if}
                <!-- Money already owed, before you sell them more. -->
                {#if r.owed > 0}
                  <span class="cr-tag cr-tag-owed num" title="Unpaid invoices on this client">Owes {money(r.owed)}</span>
                {/if}
                {#if r.ourWordsLast}
                  <span class="cr-tag cr-tag-warn" title="The newest message on this thread is one you sent, so the line below is yours - open the conversation to read theirs">Your words</span>
                {/if}
              </div>

              <!-- WHAT IS ON THE ROW, and whose it is. An outbound last
                   message is shown as ours rather than dressed up in quote
                   marks as if the customer said it. -->
              {#if r.text}
                <button class="cr-said" class:out={r.ourWordsLast} type="button"
                        onclick={() => openThread(r)}
                        title={r.ourWordsLast ? 'Your last message — open the conversation to read theirs' : 'Open the conversation'}>
                  {#if r.ourWordsLast}<span class="cr-said-dir">↩ you sent:</span>{/if}<span class="cr-said-t">{r.ourWordsLast ? r.text : '“' + r.text + '”'}</span>
                </button>
              {:else}
                <button class="cr-said out" type="button" onclick={() => openThread(r)}>
                  <span class="cr-said-t">No preview on this thread — open it to read the reply.</span>
                </button>
              {/if}

              <div class="cr-sub">
                {#if r.at}<span class="cr-sub-i">{when(r.at)}</span>{/if}
                <span class="cr-sub-i">{formatPhone(r.phone) || r.phone}</span>
                {#if r.address}
                  <a class="cr-sub-i cr-map" href={mapHref(r.address)} target="_blank" rel="noopener noreferrer"
                     title="Open in Maps">
                    <Icon name="map-pin" size={11} /> {r.address}
                  </a>
                {:else if !r.gone}
                  <span class="cr-sub-i muted">no address on file</span>
                {/if}
                {#if r.gone}<span class="cr-sub-i muted">record deleted</span>{/if}
              </div>
            </div>

            <div class="cr-acts">
              {#if r.phone}
                <a class="cr-btn" href={'tel:' + telHref(r.phone)} title={'Call ' + (formatPhone(r.phone) || '')}>
                  <Icon name="phone" size={13} />
                  <span class="sr-only">Call {r.name}</span>
                </a>
              {/if}
              <button class="cr-btn" type="button" onclick={() => openThread(r)} title="Open the conversation">
                <Icon name="messages" size={13} />
                <span class="sr-only">Open the conversation with {r.name}</span>
              </button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}

    <p class="cr-fine">
      Demand excludes replies that read as a no ("have someone already", "not
      interested") even when they contain the keyword — those sit under
      <b>Said no</b>. Every figure here is read from the <b>newest message on each
      conversation</b>, which is all that can be checked for two hundred people at
      once: someone who answered and then texted again shows under
      <b>Needs a look</b>, and a thread where you spoke last shows your words, not
      theirs. Both are tagged in the list. The conversation itself is the record.
    </p>
  </div>
{/if}

<style>
  .cr { display: flex; flex-direction: column; gap: var(--s-3); }
  .cr-none { margin: 0; font-size: var(--t-sm); color: var(--ink-3); font-style: italic; }
  .cr-inline-link {
    appearance: none; background: none; border: none; font: inherit; cursor: pointer;
    padding: 0; margin-left: 4px; font-size: var(--t-sm); font-style: normal;
    font-weight: 600; color: var(--accent-2);
  }
  .cr-inline-link:hover { text-decoration: underline; }
  .cr-inline-link:active { text-decoration: underline; color: var(--ink-0); }
  .cr-inline-link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: var(--r-sm); }

  /* Visually hidden, still announced. The call and thread controls are icons
     only at 44px; without this a screen reader hears "button" nine times. */
  .sr-only {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
  }

  .cr-demand { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--s-2); }
  .cr-tile {
    appearance: none; cursor: pointer; text-align: left;
    display: flex; flex-direction: column; gap: 2px;
    padding: var(--s-3) var(--s-4);
    border: 1px solid var(--line); border-radius: var(--r-md);
    background: rgba(15, 23, 42, 0.024); font: inherit;
  }
  .cr-tile.on { border-color: var(--accent-edge); background: var(--accent-fill); }
  .cr-tile:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .cr-tile-n {
    font-family: var(--font-display); font-size: var(--t-2xl); font-weight: 700;
    line-height: 1; color: var(--ink-0); font-variant-numeric: tabular-nums;
  }
  /* The keyword itself, which askedKeywords() already returns in caps — the
     text-transform was adding nothing but the tracking was. Ink, not gold: a
     reply tally is demand, not money, and the doctrine reserves gold for
     money. Measured at 375px the label narrows ('SNOW' 36.1px → 34.8px,
     'LIGHTS' 41.8px → 38.6px) against a 133.5px tile track, so it cannot
     take a second line it did not take before. */
  .cr-tile-k {
    font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.01em;
    color: var(--ink-2);
  }
  .cr-tile-sub { font-size: var(--t-xs); color: var(--ink-3); }

  /* The honest-limit callout. Amber hairline, no fill shout — it qualifies a
     number, it does not report a failure. */
  .cr-warn {
    margin: 0; display: flex; gap: 8px; align-items: flex-start;
    padding: 10px 12px; border-radius: var(--r-sm);
    border: 1px solid rgba(251,191,36,0.30); background: rgba(251,191,36,0.06);
    font-size: var(--t-xs); line-height: 1.55; color: var(--ink-2);
  }
  .cr-warn :global(svg) { flex-shrink: 0; margin-top: 2px; color: var(--amber); }
  .cr-warn b { color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .cr-warn em { font-style: normal; font-weight: 700; color: var(--amber); }

  .cr-note {
    margin: 0; padding: 10px 12px; border-radius: var(--r-sm);
    border: 1px solid var(--line); background: rgba(15, 23, 42, 0.024);
    font-size: var(--t-xs); line-height: 1.55; color: var(--ink-2);
  }
  .cr-note b { color: var(--ink-1); }

  .cr-bar { display: flex; justify-content: space-between; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
  .cr-chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .cr-chip {
    appearance: none; cursor: pointer; font: inherit;
    display: inline-flex; align-items: center; gap: 6px;
    min-height: 44px; padding: 0 12px; border-radius: var(--r-pill);
    font-size: var(--t-xs); font-weight: 700; color: var(--ink-2);
    background: rgba(15, 23, 42, 0.024); border: 1px solid var(--line);
  }
  .cr-chip b { color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .cr-chip.on { background: var(--accent-fill); border-color: var(--accent-edge); color: var(--cwc-cobalt-2); }
  .cr-chip.on b { color: var(--cwc-cobalt-2); }
  .cr-chip-warn::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; vertical-align: 1px; background: var(--amber); }
  .cr-chip:focus-visible, .cr-copy:focus-visible, .cr-mini:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .cr-copy {
    appearance: none; cursor: pointer; font: inherit;
    display: inline-flex; align-items: center; gap: 6px;
    min-height: 44px; padding: 0 14px; border-radius: var(--r-md);
    font-size: var(--t-xs); font-weight: 700; color: var(--ink-2);
    background: rgba(15, 23, 42, 0.036); border: 1px solid var(--line-2);
  }
  .cr-baracts { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  /* The one filled control on this screen, because it is the one thing the
     screen is FOR. It writes; it does not send — nothing on this tab can. */
  .cr-write {
    appearance: none; cursor: pointer; font: inherit;
    display: inline-flex; align-items: center; gap: 6px;
    min-height: 44px; padding: 0 16px; border-radius: var(--r-md);
    font-size: var(--t-xs); font-weight: 800; color: var(--cwc-cobalt-2);
    background: var(--accent-fill); border: 1px solid var(--accent-edge);
  }
  .cr-write:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* When there is nothing to write, the reason takes the button's place rather
     than a greyed control with no explanation on it. */
  .cr-writeoff { font-size: var(--t-xs); color: var(--ink-4); max-width: 42ch; line-height: 1.45; }

  /* ── Progress ──────────────────────────────────────────────────────── */
  .cr-prog {
    display: flex; align-items: center; justify-content: space-between;
    gap: var(--s-2); flex-wrap: wrap;
    padding: 8px 12px; border-radius: var(--r-sm);
    border: 1px solid var(--line); background: rgba(15, 23, 42, 0.024);
  }
  .cr-prog-t {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-xs); color: var(--ink-2); line-height: 1.5;
  }
  .cr-prog-t b { color: var(--ink-0); font-weight: 700; }
  .cr-prog-t :global(svg) { color: var(--green); flex-shrink: 0; }
  .cr-prog-acts { display: flex; gap: 6px; }
  .cr-mini {
    appearance: none; cursor: pointer; font: inherit;
    display: inline-flex; align-items: center; min-height: 44px; padding: 0 12px;
    border-radius: var(--r-pill); font-size: var(--t-xs); font-weight: 700;
    color: var(--ink-2); background: rgba(15, 23, 42, 0.036); border: 1px solid var(--line-2);
  }
  .cr-mini.on { color: var(--cwc-cobalt-2); border-color: var(--accent-edge); background: var(--accent-fill); }
  .cr-prog-note { margin: -6px 0 0; font-size: var(--t-xs); color: var(--ink-4); }

  /* ── Rows ──────────────────────────────────────────────────────────── */
  .cr-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .cr-row {
    display: grid;
    grid-template-columns: auto minmax(0,1fr) auto;
    grid-template-areas: "mark main acts";
    gap: 4px var(--s-2);
    align-items: start; padding: 6px 10px 8px;
    border: 1px solid var(--line); border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.024);
  }
  /* Worked is a state, not a deletion — everything stays readable, it just
     stops competing with the calls still to make.
     AND IT FADES INTO THAT STATE. .cr-row carried no transition at all, so
     ticking a row snapped it to half opacity with a strike-through in a
     single frame. On a list you work down one person at a time that reads as
     the row glitching rather than as the mark you just made landing — and
     with `hideWorked` on, the row also LEAVES, which makes an unannounced
     snap doubly disorienting. Opacity and colour only; nothing moves, so the
     rows below never jump under the thumb mid-run. */
  .cr-row { transition: background-color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out); }
  .cr-row.done { background: transparent; border-color: color-mix(in srgb, var(--line) 55%, transparent); }
  .cr-row.done .cr-name,
  .cr-row.done .cr-said,
  .cr-row.done .cr-sub { opacity: 0.5; }
  .cr-name, .cr-said, .cr-sub { transition: opacity var(--d-fast) var(--ease-out); }
  .cr-row.done .cr-name { text-decoration: line-through; text-decoration-thickness: 1px; }

  .cr-mark {
    grid-area: mark; appearance: none; cursor: pointer; font: inherit;
    width: 44px; min-height: 44px; padding: 0; position: relative;
    display: inline-flex; align-items: center; justify-content: center;
    background: none; border: none; color: var(--ink-3);
  }
  .cr-mark:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; border-radius: var(--r-sm); }
  .cr-box {
    width: 20px; height: 20px; border-radius: 6px;
    display: inline-flex; align-items: center; justify-content: center;
    border: 1.5px solid var(--line-2); background: rgba(15, 23, 42, 0.036);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .cr-box.on { background: var(--accent); border-color: var(--accent); color: #fff; }
  /* The tick is the one control on the row that changes a record, and it sits
     inside a borderless 44px button — so app.css's global opacity dip applies
     to a button that paints nothing, i.e. to nothing. The box itself answers:
     a ring on contact, which reads at 20px without moving anything. */
  .cr-mark:active .cr-box { transition-duration: 0s; box-shadow: 0 0 0 4px var(--accent-fill); }

  .cr-main { grid-area: main; display: flex; flex-direction: column; gap: 3px; min-width: 0; padding-top: 11px; }
  .cr-top { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-width: 0; }
  .cr-name {
    appearance: none; background: none; border: none; padding: 0; font: inherit; cursor: pointer;
    font-size: var(--t-sm); font-weight: 700; color: var(--ink-0); text-align: left;
  }
  .cr-name:hover { color: var(--accent-2); }
  .cr-name:active { color: var(--accent-2); text-decoration: underline; }
  .cr-name:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: var(--r-sm); }
  /* THE FLOOR, FOR THE THREE LINK-SHAPED CONTROLS IN THIS FILE. Every button
     with a box here is already floored at 44 unconditionally — .cr-chip,
     .cr-copy, .cr-mini, .cr-mark, .cr-btn — but the ones that render as bare
     text were left at `padding: 0`: the name (opens the client/lead record),
     the empty-state escapes ("Show them again →" is the ONLY way out of an
     empty bucket) and the map link (a primary tap on a quoting run). All
     three are ~17px tall on every viewport. Halo, not padding: padding on
     .cr-name would push the tag chips beside it out of baseline, and on
     .cr-inline-link it would break the sentence it sits inside. */
  .cr-name, .cr-inline-link, .cr-map { position: relative; }
  .cr-name::after,
  .cr-inline-link::after,
  .cr-map::after {
    content: '';
    position: absolute;
    left: -4px; right: -4px;
    top: 50%; height: 44px;
    transform: translateY(-50%);
  }

  .cr-said {
    appearance: none; background: none; border: none; padding: 0; font: inherit; cursor: pointer;
    text-align: left; min-width: 0;
    font-size: var(--t-xs); color: var(--ink-2); line-height: 1.45;
    /* Clamped to three lines, not one. A one-line ellipsis on a quoting list
       hides the half of the reply that says WHICH driveway and how many cars,
       which is the whole reason the text is on the row. */
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3;
    line-clamp: 3; overflow: hidden;
  }
  .cr-said:hover { color: var(--ink-0); }
  .cr-said:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: var(--r-sm); }
  .cr-said.out { color: var(--ink-4); font-style: italic; }
  .cr-said-dir { color: var(--ink-4); font-weight: 700; margin-right: 4px; font-style: normal; }

  .cr-sub { display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; min-width: 0; }
  .cr-sub-i {
    font-size: var(--t-xs); color: var(--ink-3);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%;
  }
  .cr-sub-i.muted { color: var(--ink-4); }
  .cr-map {
    display: inline-flex; align-items: center; gap: 4px;
    color: var(--ink-3); text-decoration: none;
  }
  .cr-map:hover { color: var(--accent-2); text-decoration: underline; }
  .cr-map:active { color: var(--accent-2); text-decoration: underline; }
  .cr-map:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: var(--r-sm); }

  /* A matched keyword is a fact about the reply, not a payment. The gold fill
     and gold hairline went with the gold ink — a chip that reads as money in
     non-money ink is worse than either. --bg-3 is the ladder's chip step. */
  .cr-tag {
    font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.01em;
    padding: 2px 7px; border-radius: var(--r-sm); white-space: nowrap;
    color: var(--ink-2); background: var(--bg-3);
    border: 1px solid var(--line);
  }
  .cr-tag-quiet { color: var(--ink-3); background: rgba(15, 23, 42, 0.048); border-color: var(--line); }
  /* Owed and warning tags: the neutral tag with the tone dot, not a red or
     amber tinted capsule. */
  .cr-tag-owed { color: var(--ink-0); letter-spacing: 0; }
  .cr-tag-owed::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; vertical-align: 1px; background: var(--red); }
  .cr-tag-warn { color: var(--ink-1); }
  .cr-tag-warn::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; vertical-align: 1px; background: var(--amber); }

  .cr-acts { grid-area: acts; display: flex; gap: 4px; flex-shrink: 0; }
  .cr-btn {
    appearance: none; cursor: pointer; text-decoration: none; position: relative;
    width: 44px; min-height: 44px;
    display: inline-flex; align-items: center; justify-content: center;
    border-radius: var(--r-sm); color: var(--ink-2);
    background: rgba(15, 23, 42, 0.048); border: 1px solid var(--line-2);
  }
  .cr-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .cr-fine { margin: 0; font-size: var(--t-xs); color: var(--ink-4); line-height: 1.55; }
  .cr-fine b { color: var(--ink-3); font-weight: 700; }

  /* Hover states behind the capability query — on a phone these are either
     dead weight or a state that sticks after a tap. */
  @media (hover: hover) {
    .cr-tile:hover { border-color: var(--line-2); background: rgba(15, 23, 42, 0.048); }
    .cr-chip:hover { color: var(--ink-1); border-color: var(--line-2); }
    .cr-copy:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.072); }
    .cr-write:hover { background: var(--accent-edge); color: var(--ink-0); }
    .cr-mini:hover { color: var(--ink-0); border-color: var(--line-2); }
    .cr-mark:hover .cr-box { border-color: var(--accent-edge); }
    .cr-btn:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.096); }
  }

  /* At 360px the two 44px controls plus the tick leave ~200px of text, which
     truncates an address to nothing. Below 520 the actions drop to their own
     row and the text gets the full width. */
  @media (max-width: 520px) {
    .cr-row {
      grid-template-columns: auto minmax(0,1fr);
      grid-template-areas: "mark main" ". acts";
    }
    .cr-acts { justify-content: flex-start; padding-top: 2px; }
    .cr-prog { align-items: flex-start; }
  }
</style>
