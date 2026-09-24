<script>
  /* ═══ PROVISIONING — "is this tenant actually ready to run?" ════════════
     docs/control-plane.md §3.8.

     WHY THIS IS A CHECKLIST AND NOT A WIZARD: under project-per-tenant every
     gate below is an OWNER ACTION with real calendar time attached, and none
     of them are code. A carrier's A2P 10DLC queue is not shortened by a
     progress bar. So the console records what has happened and shows what has
     not; it does not pretend to perform any of it.

     THE ONE THAT COSTS THE MOST IF IT IS WRONG is the region, because a
     Firestore database's location is immutable after creation — the only
     migration is export and import. It is listed first for that reason.

     `provisioning.blockedOn[]` is also what the fleet row renders for a
     tenant still in setup, so a half-provisioned tenant is never scored on
     metrics that assume they are running.
  */
  import OpsPanel from '../../lib/ops/OpsPanel.svelte';
  import Empty from '../../lib/ops/Empty.svelte';
  import ToneDot from '../../lib/ops/ToneDot.svelte';
  import { registry } from '../../lib/ops/registry.svelte.js';
  import { opsHref } from '../../lib/ops/route.svelte.js';
  import { shortCodeOf } from '../../lib/ops/mark.js';

  /* The gates, in the order they must actually happen. `why` is on screen and
     not in a tooltip: the cost of each one being skipped is the reason the
     checklist exists, and a checklist whose items are unexplained becomes a
     list people tick. */
  const GATES = [
    { key: 'region', label: 'region chosen',
      why: 'immutable after the database is created — the only migration is export and import' },
    { key: 'twilioAccount', label: 'their own Twilio account',
      why: 'their sends bill to them and their sending reputation stays theirs' },
    { key: 'a2pBrand', label: 'A2P brand filed',
      why: 'a carrier queue nothing shortens — file at contract signature, not at go-live' },
    { key: 'a2pCampaign', label: 'A2P campaign approved',
      why: 'until it clears, sends are silently filtered and the tenant thinks the app is broken' },
    { key: 'stripeKeys', label: 'their own Stripe keys',
      why: 'money moves between their customer and them — never through the platform' },
    { key: 'dpaSigned', label: 'DPA signed',
      why: 'this is somebody else’s customers’ personal information from the first import' },
    { key: 'exportProven', label: 'export proven',
      why: 'an export nobody has run is not a promise you can make about someone’s business' },
    { key: 'restoreDrill', label: 'restore drill performed',
      why: 'a backup you have never restored is a belief, not a backup' }
  ];

  const rows = $derived(
    registry.tenants.map((t) => {
      const c = t.provisioning?.checklist || {};
      const done = GATES.filter((g) => c[g.key]).length;
      return { t, c, done, blocked: Array.isArray(t.provisioning?.blockedOn) ? t.provisioning.blockedOn : [] };
    })
  );
  const inSetup = $derived(rows.filter((r) => r.done < GATES.length));
</script>

<header class="head">
  <p class="ops-eyebrow">owner actions, with calendar time attached</p>
  <h1 class="ops-h1">Provisioning</h1>
  <p class="ops-question">is this tenant actually ready to run?</p>
</header>

{#if registry.status === 'unwired'}
  <Empty kind="wiring"
         title="no registry is connected"
         body="The checklist lives on each tenant's registry record, which CP-1 has not built." />
{:else if rows.length === 0}
  <Empty kind="world"
         title="nothing provisioned yet"
         body="Provisioning mints the tenant id and records the placement. Creating the Firebase
               project itself stays a manual step for the founding ten — the console records it,
               it does not perform it." />
{:else}
  <div class="ops-stack">
    <OpsPanel title="Tenants in setup" meta={`${inSetup.length} of ${rows.length}`} flush>
      {#if inSetup.length === 0}
        <div class="pad">
          <Empty kind="resting" title="every tenant is fully provisioned"
                 body="Nothing is waiting on a carrier, a signature or a drill." />
        </div>
      {:else}
        <div class="tbl-scroll">
          <table class="tbl">
            <thead>
              <tr>
                <th class="th-name">tenant</th>
                {#each GATES as g (g.key)}
                  <th class="th-gate" title={g.why}>{g.label}</th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each inSetup as r (r.t.tenantId)}
                <tr>
                  <td class="td-name">
                    <a href={opsHref('tenant', r.t.tenantId)} class="ops-trunc">
                      {r.t.identity?.businessName || r.t.tenantId}
                    </a>
                    <span class="td-code ops-mono">{shortCodeOf(r.t)}</span>
                  </td>
                  {#each GATES as g (g.key)}
                    <td class="td-gate">
                      <ToneDot tone={r.c[g.key] ? 'positive' : 'muted'}
                               label="{g.label}: {r.c[g.key] ? 'done' : 'outstanding'}" />
                    </td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </OpsPanel>

    <OpsPanel title="What each gate costs if it is skipped" flush>
      <ul class="gates">
        {#each GATES as g (g.key)}
          <li class="gate">
            <span class="g-label">{g.label}</span>
            <span class="g-why">{g.why}</span>
          </li>
        {/each}
      </ul>
    </OpsPanel>

    <div class="ops-banner">
      <span>
        While an A2P campaign is in the carrier queue the honest state for the tenant's app is
        <strong>“texting pending carrier approval”</strong> — not a send queue quietly filling with
        messages carriers will filter.
      </span>
    </div>
  </div>
{/if}

<style>
  .head { margin-bottom: var(--ops-s-5); }
  .pad { padding: var(--ops-s-4); }

  /* A matrix is the right shape here — eight boolean gates across N tenants
     is exactly what a table is for — but it must never make the PAGE scroll
     sideways. It scrolls inside its own rail. */
  .tbl-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  .tbl { width: 100%; border-collapse: collapse; min-width: 720px; }
  .tbl th, .tbl td { text-align: left; padding: 9px var(--ops-s-3); }
  .tbl thead th {
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-3);
    border-bottom: 1px solid var(--ops-line);
    vertical-align: bottom;
  }
  .th-gate { width: 84px; }
  .tbl tbody tr { border-bottom: 1px solid var(--ops-line); }
  .tbl tbody tr:last-child { border-bottom: 0; }
  .td-name { display: flex; align-items: baseline; gap: var(--ops-s-2); min-width: 0; }
  .td-name a {
    font-size: var(--ops-t-sm);
    font-weight: 600;
    color: var(--ops-ink-0);
    text-decoration: none;
    max-width: 22ch;
  }
  .td-name a:hover { text-decoration: underline; }
  .td-code { font-size: var(--ops-t-label); color: var(--ops-ink-4); }
  .td-gate { }

  .gates { list-style: none; margin: 0; padding: 0; }
  .gate {
    display: grid;
    grid-template-columns: 210px minmax(0, 1fr);
    gap: var(--ops-s-3);
    align-items: baseline;
    padding: 9px var(--ops-s-4);
    border-bottom: 1px solid var(--ops-line);
  }
  .gate:last-child { border-bottom: 0; }
  .g-label { font-size: var(--ops-t-sm); font-weight: 600; color: var(--ops-ink-1); }
  .g-why { font-size: var(--ops-t-label); color: var(--ops-ink-3); }
  @media (max-width: 720px) {
    .gate { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  }
</style>
