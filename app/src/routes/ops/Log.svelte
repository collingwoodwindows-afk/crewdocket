<script>
  /* ═══ THE OPS LOG — "what did we do to whom, and can they see it too?" ══
     docs/control-plane.md §3.7 and §5.1.

     THE RULE THIS SCREEN IS A VIEW OF: every console action is a server-side
     callable that writes its own audit line IN THE SAME TRANSACTION. If the
     log write fails, the action fails. The alternative — write the change,
     then write the log — produces exactly one artefact over a long enough
     time: an action with no log line, discovered later, unexplainable.

     Nothing writes here from a browser. The collection is `allow write: if
     false` for every client identity INCLUDING the platform's, which is why
     this screen has no delete, no edit and no filter that can hide a row. It
     is also retained independently of tenant data, so it survives offboarding
     — a distinction that belongs in the DPA rather than being discovered.

     The per-tenant slice of these same records is mirrored into the tenant's
     own app. Not a summary of them. The same rows.
  */
  import OpsPanel from '../../lib/ops/OpsPanel.svelte';
  import Empty from '../../lib/ops/Empty.svelte';
  import ToneDot from '../../lib/ops/ToneDot.svelte';
  import { opsLog, opsClock } from '../../lib/ops/registry.svelte.js';
  import { ago, dateTime } from '../../lib/ops/format.js';
  import { opsHref } from '../../lib/ops/route.svelte.js';

  const entries = $derived(
    [...(opsLog.entries || [])].sort((a, b) => (b.at || 0) - (a.at || 0))
  );

  /* Actions that touch a tenant's data or money read louder than actions that
     touch the registry. The tone is on the DOT only — a log is a document,
     not a dashboard, and a page of coloured rows is unreadable. */
  function toneOf(action = '') {
    if (action.startsWith('support.')) return 'cobalt';
    if (action.startsWith('tenant.suspend') || action.startsWith('tenant.offboard')) return 'negative';
    if (action.startsWith('plan.') || action.startsWith('promo.') || action.startsWith('trial.')) return 'warning';
    return 'muted';
  }
</script>

<header class="head">
  <p class="ops-eyebrow">append-only · server-written</p>
  <h1 class="ops-h1">Ops log</h1>
  <p class="ops-question">what did we do to whom, and can the tenant see the same thing?</p>
</header>

<OpsPanel title="Every action" meta={entries.length ? String(entries.length) : ''} flush>
  {#if opsLog.status === 'unwired'}
    <div class="pad">
      <Empty kind="wiring"
             title="the log is not connected"
             body="CP-5 owns the ops log and the withOpsLog wrapper every action goes through.
                   Until it exists there is nothing to read — and, correspondingly, there is no
                   console action that can be taken." />
    </div>
  {:else if entries.length === 0}
    <div class="pad">
      <Empty kind="resting"
             title="nothing has been done yet"
             body="No action has been taken against any tenant." />
    </div>
  {:else}
    <ul class="log">
      {#each entries as e (e.id)}
        <li class="log-row">
          <ToneDot tone={toneOf(e.action)} />
          <span class="l-when ops-num" title={dateTime(e.at)}>{ago(e.at, opsClock.now)}</span>
          <span class="l-action ops-mono">{e.action}</span>
          <span class="l-tenant ops-trunc">
            {#if e.tenantId}
              <a href={opsHref('tenant', e.tenantId)}>{e.tenantName || e.tenantId}</a>
            {:else}<span class="dim">platform</span>{/if}
          </span>
          <span class="l-what">{e.summary}</span>
          <span class="l-actor ops-trunc" title={e.actor}>{e.actor}</span>
        </li>
      {/each}
    </ul>
  {/if}
</OpsPanel>

<p class="note">
  This log cannot be edited or deleted from any client, including this one, and it is retained
  independently of tenant data so it survives an offboarding. There is no filter on this screen
  that can hide a row — a log with a hide control is a log nobody can rely on.
</p>

<style>
  .head { margin-bottom: var(--ops-s-5); }
  .pad { padding: var(--ops-s-4); }

  .log { list-style: none; margin: 0; padding: 0; }
  .log-row {
    display: grid;
    grid-template-columns: 6px 54px 130px minmax(0, 1fr) minmax(0, 2.4fr) minmax(0, 1fr);
    align-items: baseline;
    gap: var(--ops-s-3);
    padding: 10px var(--ops-s-4);
    border-bottom: 1px solid var(--ops-line);
    font-size: var(--ops-t-sm);
  }
  .log-row:last-child { border-bottom: 0; }
  .l-when { color: var(--ops-ink-4); font-size: var(--ops-t-label); white-space: nowrap; }
  .l-action { color: var(--ops-ink-2); font-size: var(--ops-t-label); }
  .l-tenant a { color: var(--ops-ink-1); text-decoration: none; }
  .l-tenant a:hover { text-decoration: underline; }
  .l-what { color: var(--ops-ink-2); }
  .l-actor { color: var(--ops-ink-4); font-size: var(--ops-t-label); text-align: right; }
  .dim { color: var(--ops-ink-4); }

  @media (max-width: 960px) {
    .log-row {
      grid-template-columns: 6px 54px minmax(0, 1fr);
      row-gap: 2px;
    }
    .l-action { grid-column: 3; }
    .l-tenant { grid-column: 2 / -1; }
    .l-what { grid-column: 2 / -1; }
    .l-actor { grid-column: 2 / -1; text-align: left; }
  }

  .note {
    margin: var(--ops-s-4) 0 0;
    font-size: var(--ops-t-label);
    color: var(--ops-ink-4);
    max-width: 92ch;
  }
</style>
