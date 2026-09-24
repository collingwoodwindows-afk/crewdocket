<script>
  // OptOutChip — THE one control on THE one field.
  //
  // `smsOptOut` on the client or lead row is what the campaign audience, the
  // chase queue, the composer and the server all read. This chip is the only
  // place a person flips it by hand, and it writes the provenance beside it
  // (`smsOptOutAt`, `smsOptOutVia: 'crm'`) so the record drills and the
  // chase queue can say WHEN and HOW instead of showing a blank "via".
  //
  // A stated fact with a tone dot, not a tinted banner. 44px tall on every
  // pointer; nothing here reveals on hover.
  import { updateClient, updateLead } from './store.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';

  let { record = null, kind = 'client' } = $props();

  let busy = $state(false);
  const opted = $derived(record?.smsOptOut === true);
  const who = $derived(record?.name || ('this ' + (kind === 'lead' ? 'lead' : 'client')));

  async function setConsent(next) {
    if (!record || busy) return;
    busy = true;
    const fields = {
      smsOptOut: next,
      smsOptOutAt: new Date().toISOString(),
      smsOptOutVia: 'crm'
    };
    try {
      if (kind === 'lead') await updateLead(record.id, fields);
      else await updateClient(record.id, fields);
      toast.success(next ? 'Campaigns off for ' + who : 'Back on campaign lists');
    } catch (e) {
      toast.error(actionFailed(next ? 'turn campaigns off' : 'put them back on campaign lists', e));
    } finally {
      busy = false;
    }
  }
</script>

{#if record}
  <button
    class="optout-chip"
    class:opted
    type="button"
    aria-pressed={opted}
    disabled={busy}
    onclick={() => setConsent(!opted)}
  >
    <span class="oc-dot" aria-hidden="true"></span>
    <span class="oc-label">{opted ? 'Opted out of campaigns' : 'OK to text campaigns'}</span>
    <span class="oc-hint">{busy ? 'Saving' : (opted ? 'Allow again' : 'Exclude')}</span>
  </button>
{/if}

<style>
  .optout-chip {
    appearance: none;
    width: 100%;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    gap: var(--s-2);
    padding: var(--s-2) var(--s-1);
    border-radius: var(--r-md);
    background: transparent;
    border: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out),
                background-color var(--d-fast) var(--ease-out);
  }
  .optout-chip:hover { color: var(--ink-0); }
  .optout-chip:active { transition-duration: 0s; background-color: var(--bg-3); }
  .optout-chip:disabled { cursor: default; color: var(--ink-4); }
  .optout-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .oc-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--green);
    flex: none;
  }
  .optout-chip.opted .oc-dot { background: var(--red); }
  .oc-label { flex: 1 1 auto; min-width: 0; }
  .oc-hint {
    flex: none;
    color: var(--ink-3);
    font-size: var(--t-xs);
    font-variant-numeric: tabular-nums;
  }
  @media (prefers-reduced-motion: reduce) {
    .optout-chip { transition: none; }
  }
</style>
