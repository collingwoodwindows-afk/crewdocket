<script>
  // One deal CrewDocket picked up from the owner's own messaging apps
  // (functions/ambient-fns.js). Built to be read in two seconds: who, the
  // deal as it stands now, what moved on the way there, the customer's own
  // words as proof, and one button. The button hands the conversation to the
  // assistant, which makes the usual Confirm card — nothing is booked from here.
  let { item, busy = false, disabled = false, target = false, onrun, ondismiss } = $props();

  const STAGE = {
    agreed: { label: 'Ready to book', tone: 'go' },
    changed: { label: 'Changed', tone: 'warn' },
    cancelled: { label: 'Cancelled', tone: 'bad' },
    quote_requested: { label: 'Wants a price', tone: 'info' },
    inquiry: { label: 'New lead', tone: 'info' }
  };
  const VERB = { book: 'Book it', reschedule: 'Update the job', cancel: 'Cancel the job', quote: 'Quote it', lead: 'Add the lead' };

  const stage = $derived(STAGE[item.stage] || STAGE.agreed);
  const who = $derived(item.customer || item.title || 'Customer');
  const initials = $derived(who.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '#');
  // "Sarah Mitchell: Thu afternoon, windows only, $280" → the part after the name.
  const deal = $derived.by(() => {
    const t = String(item.text || '');
    const i = t.indexOf(':');
    return i > 0 && i < 40 ? t.slice(i + 1).trim() : t;
  });
</script>

<article class="pk" class:is-target={target} id={'pk-' + item.id} data-tone={stage.tone} tabindex="-1">
  <header class="pk-h">
    <span class="pk-av" aria-hidden="true">{initials}</span>
    <div class="pk-who">
      <b>{who}</b>
      <span>{item.appName || 'Messages'}</span>
    </div>
    <span class="pk-stage">{stage.label}</span>
  </header>

  <p class="pk-deal">{deal || item.text}</p>

  {#if item.changes?.length}
    <ul class="pk-changes" aria-label="What changed">
      {#each item.changes as c (c)}<li>{c}</li>{/each}
    </ul>
  {/if}

  {#if item.evidence?.length}
    <blockquote class="pk-proof" aria-label="What they said">
      {#each item.evidence as line, i (i)}<p>&ldquo;{line}&rdquo;</p>{/each}
    </blockquote>
  {/if}

  <div class="pk-acts">
    <button class="pk-go" type="button" disabled={disabled} onclick={() => onrun?.(item)}>{busy ? 'Getting it ready…' : (VERB[item.action] || 'Handle it')}</button>
    <button class="pk-no" type="button" onclick={() => ondismiss?.(item)}>Not now</button>
  </div>
</article>

<style>
  .pk { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--bg); box-shadow: var(--v2-sh1); }
  .pk + :global(.pk) { margin-top: 10px; }
  /* The card a notification was about: ringed so the eye lands on it. */
  .pk.is-target { border-color: var(--brand, var(--accent)); box-shadow: 0 0 0 3px var(--brand-soft, var(--carbon-wash)), var(--v2-sh1); scroll-margin: 96px; }
  .pk:focus { outline: none; }
  .pk-h { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .pk-av { flex: 0 0 auto; width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: var(--brand-soft, #e6f4ee); color: var(--brand-ink, var(--accent-ink)); font-weight: 700; font-size: var(--t-sm); }
  .pk-who { display: flex; flex-direction: column; min-width: 0; flex: 1; line-height: 1.25; }
  .pk-who b { font-size: 15px; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pk-who span { font-size: var(--t-label); color: var(--mute); }
  .pk-stage { flex: 0 0 auto; font-size: var(--t-xs); font-weight: 700; padding: 4px 10px; border-radius: var(--r-pill); background: var(--soft); color: var(--ink2); }
  .pk[data-tone='go'] .pk-stage { background: var(--brand-soft, #e6f4ee); color: var(--brand-ink, var(--accent-ink)); }
  .pk[data-tone='warn'] .pk-stage { background: #fef3c7; color: var(--rust); }
  .pk[data-tone='bad'] .pk-stage { background: #fee2e2; color: #991b1b; }
  .pk[data-tone='info'] .pk-stage { background: #e0ecff; color: #1e40af; }
  .pk-deal { margin: 0; font-size: 17px; font-weight: 600; line-height: 1.35; color: var(--ink); letter-spacing: -.008em; }
  .pk-changes { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
  .pk-changes li { font-size: var(--t-label); font-weight: 600; padding: 3px 9px; border-radius: var(--r-lg); background: var(--soft); color: var(--ink2); }
  .pk-proof { margin: 0; padding: 10px 12px; border-radius: var(--r-lg); background: var(--soft); display: flex; flex-direction: column; gap: 4px; }
  .pk-proof p { margin: 0; font-size: var(--t-sm); line-height: 1.45; color: var(--ink2); }
  .pk-acts { display: flex; gap: 8px; }
  .pk-go, .pk-no { appearance: none; font: inherit; min-height: 44px; border-radius: var(--r-lg); font-weight: 600; font-size: 15px; cursor: pointer; }
  .pk-go { flex: 1; border: 0; background: var(--brand, var(--accent-ink)); color: #fff; }
  .pk-go:disabled { opacity: .55; cursor: default; }
  .pk-no { padding: 0 16px; border: 1px solid var(--line2); background: var(--bg); color: var(--ink2); }
</style>
