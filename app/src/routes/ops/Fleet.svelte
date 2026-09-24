<script>
  /* ═══ THE FLEET — "who needs me today?" ═════════════════════════════════
     docs/control-plane.md §3.1. Every tenant, one row each, on load, with no
     filter applied. There is no search box and no sort control in v1 on
     purpose: at ten tenants a filter is a way to hide the one that needed
     you, and the sort is the product.

     THE HEADER LINE IS THE ALERTING HEARTBEAT (§6.3): "a daily one-line 'all
     9 tenants reported' message… its purpose is that its ABSENCE is
     informative — a monitoring system that only speaks when something is
     wrong is indistinguishable from a broken one." The same sentence belongs
     on the screen, not only in the digest, because the screen is where he
     will actually be looking at 7am.

     WHY THE SORT EXPLAINS ITSELF, in a line under the heading: an
     unexplained ranking is one Sam stops trusting the first time it puts a
     healthy tenant on top. The line costs 14px and it is what makes the
     order readable as a claim rather than as an opinion.
  */
  import OpsPanel from '../../lib/ops/OpsPanel.svelte';
  import TenantRow from '../../lib/ops/TenantRow.svelte';
  import Empty from '../../lib/ops/Empty.svelte';
  import ToneDot from '../../lib/ops/ToneDot.svelte';
  import { registry, opsClock, supportState } from '../../lib/ops/registry.svelte.js';
  import { attention, compareAttention, fleetSummary } from '../../lib/ops/attention.js';
  import { ago, count } from '../../lib/ops/format.js';

  const rows = $derived(
    registry.tenants
      .map((t) => ({ ...t, attn: attention(t, opsClock.now) }))
      .sort(compareAttention)
  );
  const sum = $derived(fleetSummary(rows));

  const openSessions = $derived(
    new Set(
      (supportState.grants || [])
        .filter((g) => g.state === 'open')
        .map((g) => g.tenantId)
    )
  );

  /* The heartbeat sentence. It is written so that the GOOD case is a
     sentence — "all 9 reported" — rather than the absence of a warning,
     because the absence of a warning is exactly what a broken feed also
     looks like. */
  const heartbeat = $derived(
    sum.total === 0
      ? ''
      : sum.dark === 0
        ? `all ${sum.total} reported`
        : `${sum.reporting} of ${sum.total} reported`
  );
</script>

<header class="head">
  <p class="ops-eyebrow">crewdocket</p>
  <h1 class="ops-h1">Fleet</h1>
  <p class="ops-question">who needs me today?</p>
</header>

{#if registry.status === 'error'}
  <Empty kind="wiring"
         title="the registry did not load"
         body={String(registry.error?.message || registry.error || 'unknown error')} />
{:else if registry.status === 'unwired'}
  <Empty kind="wiring"
         title="no registry is connected"
         body="This console reads a tenant registry that CP-1 has not built yet. This is not an
               empty fleet — it is an unplugged console, and the two would look identical if this
               screen rendered them the same way." />
{:else if rows.length === 0}
  <Empty kind="world"
         title="no tenants yet"
         body="Nothing has been provisioned. The first tenant is a manual owner step for the
               founding ten — the console records the placement, it does not create the project." />
{:else}
  <!-- ── The fleet line. Comparative numbers, no chart, and the counts are
       stated as facts in words rather than as four coloured tiles. ── -->
  <div class="fleetline">
    <span class="fl-item">
      <span class="ops-num fl-big">{count(sum.total)}</span>
      <span class="fl-cap">{sum.total === 1 ? 'tenant' : 'tenants'}</span>
    </span>
    <span class="fl-sep" aria-hidden="true"></span>
    <span class="fl-item" class:muted={sum.dark === 0}>
      <ToneDot tone={sum.dark ? 'negative' : 'muted'} />
      <span class="ops-num fl-big">{count(sum.dark)}</span>
      <span class="fl-cap">dark</span>
    </span>
    <span class="fl-item" class:muted={sum.critical === 0}>
      <ToneDot tone={sum.critical ? 'negative' : 'muted'} />
      <span class="ops-num fl-big">{count(sum.critical)}</span>
      <span class="fl-cap">need you</span>
    </span>
    <span class="fl-item" class:muted={sum.watch === 0}>
      <ToneDot tone={sum.watch ? 'warning' : 'muted'} />
      <span class="ops-num fl-big">{count(sum.watch)}</span>
      <span class="fl-cap">watch</span>
    </span>
    <span class="fl-item" class:muted={sum.ok === 0}>
      <ToneDot tone={sum.ok ? 'positive' : 'muted'} />
      <span class="ops-num fl-big">{count(sum.ok)}</span>
      <span class="fl-cap">ok</span>
    </span>
    <span class="fl-beat" data-tone={sum.dark ? 'negative' : undefined}>{heartbeat}</span>
  </div>

  <p class="sortnote">
    Sorted by what needs you, worst first. Anything that has stopped reporting sorts above
    everything else — a tenant with no data is never rendered as healthy. Each row names the
    signal that put it there.
  </p>

  <OpsPanel title="Tenants" flush>
    {#snippet head()}
      <span class="ops-panel-meta">
        registry synced {registry.syncedAt ? ago(registry.syncedAt, opsClock.now) : '—'}
      </span>
    {/snippet}
    <div class="rows">
      {#each rows as t (t.tenantId)}
        <TenantRow {t} attn={t.attn} supportOpen={openSessions.has(t.tenantId)} />
      {/each}
    </div>
  </OpsPanel>
{/if}

<style>
  .head { margin-bottom: var(--ops-s-5); }

  /* ── The fleet line ─────────────────────────────────────────────────────
     Five counts and a sentence, on one rule. Not five KPI cards: a card grid
     at the top of a list is the pattern that pushes the actual list below
     the fold on a phone, and the list is the screen. */
  .fleetline {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--ops-s-2) var(--ops-s-5);
    padding-bottom: var(--ops-s-3);
    border-bottom: 1px solid var(--ops-line);
  }
  .fl-item { display: inline-flex; align-items: baseline; gap: 6px; }
  .fl-item.muted .fl-big { color: var(--ops-ink-4); }
  .fl-item.muted .fl-cap { color: var(--ops-ink-4); }
  .fl-big {
    font-size: var(--ops-t-xl);
    font-weight: 600;
    letter-spacing: -0.025em;
    line-height: 1;
    color: var(--ops-ink-0);
  }
  .fl-cap {
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-3);
  }
  .fl-sep { width: 1px; align-self: stretch; background: var(--ops-line); }
  .fl-beat {
    margin-left: auto;
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-3);
    font-variant-numeric: tabular-nums;
  }
  .fl-beat[data-tone='negative'] { color: var(--ops-negative); }

  .sortnote {
    margin: var(--ops-s-3) 0 var(--ops-s-4);
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-4);
    max-width: 88ch;
  }

  .rows { display: flex; flex-direction: column; }

  @media (max-width: 720px) {
    .fleetline { gap: var(--ops-s-2) var(--ops-s-4); }
    .fl-big { font-size: var(--ops-t-lg); }
    .fl-sep { display: none; }
    /* The heartbeat takes its own line on a phone rather than being pushed
       off the end of a wrapped flex row — it is the sentence whose absence
       is the signal, so it may not be the thing that gets clipped. */
    .fl-beat { margin-left: 0; width: 100%; }
  }
</style>
