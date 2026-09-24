<script>
  // ─── CashBadge ──────────────────────────────────────────────────────────
  // Tiny re-usable indicator for "this job was paid in cash". Surfaces
  // anywhere a job is shown — calendar block, list row, drill chip — so
  // Sam can scan a screen and instantly see what cash is floating around
  // in his crew's pockets.
  //
  // Variants:
  //   variant="dot"    — small filled dot only (16px); fits calendar slots
  //   variant="chip"   — pill with amount + collector (default)
  //   variant="inline" — short text "Cash · Shiro" (for tight list rows)
  //
  // Color: amber to match the contractor page cash chip and the dashboard
  // "cash held" KPI. Tooltip always shows collector + amount.

  import Icon from './Icon.svelte';
  import { money } from './format.js';
  import { displayCleaner } from './format.js';
  import { isJobDone, isJobPaid } from './pay.js';

  let {
    job,
    variant = 'chip',
    showAmount = true,
    showCollector = true
  } = $props();

  const amount   = $derived(Number(job?.total) || 0);
  const collector = $derived(job?.cashCollector || '');
  // Cash with nobody named against it is the one state that quietly costs
  // money: pay.js cashCollectedBy() can't attribute it, so it never comes off
  // what the shop owes that person. Until now the badge just said "Cash" and
  // the gap only surfaced in an admin radar panel on /crew. Saying it on the
  // badge puts the problem wherever a job is rendered — day sheet, drill,
  // pay history — at the moment someone can still fix it.
  //
  // But ONLY once the cash is actually in somebody's pocket. The badge renders
  // on any payMethod:'cash' job — including tomorrow's booking on the day
  // sheet — and an upcoming job has no collector because nothing has been
  // collected. Same truth-test as the audit lane (needsCashCollector on /jobs,
  // the /crew radar): done AND paid, or it is a fact, not a fault.
  const inHand = $derived(isJobDone(job) && isJobPaid(job));
  const unattributed = $derived(showCollector && !collector && inHand);
  const tooltip = $derived.by(() => {
    const parts = [isJobPaid(job) ? 'Paid in cash' : 'Pays in cash'];
    if (collector) parts.push('collected by ' + displayCleaner(collector));
    else if (unattributed) parts.push("no collector recorded — this cash isn't credited against anyone's pay");
    if (amount)    parts.push(money(amount));
    return parts.join(' · ');
  });
</script>

{#if variant === 'dot'}
  <span class="cb-dot" title={tooltip} aria-label={tooltip}></span>
{:else if variant === 'inline'}
  <span class="cb-inline" class:orphan={unattributed} title={tooltip}>
    <Icon name="money" size={10} />
    <!-- "no collector" is an ACCUSATION — it only prints once the cash is in
         hand (unattributed). An upcoming cash booking just says "Cash". -->
    <span class="cb-text">Cash{showCollector && collector ? ' · ' + displayCleaner(collector) : unattributed ? ' · no collector' : ''}</span>
  </span>
{:else}
  <span class="cb-chip" class:orphan={unattributed} title={tooltip}>
    <Icon name="money" size={11} />
    <span class="cb-text">
      Cash
      {#if showAmount && amount > 0}
        <span class="cb-amt mono">{money(amount)}</span>
      {/if}
      {#if showCollector && (collector || unattributed)}
        <span class="cb-coll">· {collector ? displayCleaner(collector) : 'no collector'}</span>
      {/if}
    </span>
  </span>
{/if}

<style>
  /* Dot — minimal indicator, fits inside calendar slots.
     Every amber surface below is mixed from the muted --amber token rather
     than the old raw rgb(251,191,36). The two were drifting: the text used
     the CARBON token while the fill, border and ring still used the brighter
     pre-chroma-diet amber, so the chip read as two different colours. */
  .cb-dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex-shrink: 0;
  }

  /* Inline — short label for tight rows */
  .cb-inline {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .cb-inline :global(svg) { color: var(--ink-3); }

  /* Chip — an icon and words, no capsule. Paying in cash is a FACT, so it is
     ink; it was an amber-filled, amber-ringed, amber-lettered pill, which is
     three colourings of a thing that is not a warning. 4px vertical + lh 1 is
     StatusPill's sm geometry, so the two still share one rail on JobRow. */
  .cb-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 0;
    line-height: 1;
    border-radius: 0;
    background: transparent;
    border: none;
    color: var(--ink-1);
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .cb-text { display: inline-flex; align-items: center; gap: 5px; }
  .cb-amt { font-variant-numeric: tabular-nums; font-weight: 600; }
  .cb-chip :global(svg) { color: var(--ink-3); flex: none; }
  .cb-coll {
    text-transform: none;
    letter-spacing: 0;
    font-weight: 500;
    color: var(--ink-3);
  }

  /* Unattributed cash IS the exception — an open loop that quietly costs
     somebody pay — so it, and only it, earns the dot. The words stay ink;
     the missing collector is the part in weight. */
  .cb-chip.orphan::before,
  .cb-inline.orphan::before {
    content: '';
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--red);
    flex: none;
  }
  .cb-chip.orphan .cb-coll,
  .cb-inline.orphan { color: var(--ink-1); font-weight: 600; }
</style>
