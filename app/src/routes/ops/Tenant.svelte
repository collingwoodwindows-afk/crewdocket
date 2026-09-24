<script>
  /* ═══ TENANT DETAIL — "what is true about this business right now?" ══════
     docs/control-plane.md §3.2. ONE SCROLLING PAGE, NO TABS — "tabs hide the
     thing you needed". Sections in the order of a support call:

       health → usage & cost → billing → people → support history → notes →
       placement & links

     NOTHING ON THIS SCREEN READS THE TENANT'S DATA. Every figure here came
     out of a `TenantReport@1` envelope: numbers, timestamps and closed enums,
     with not one free string sourced from their book (§2.3). That is why the
     console can be a small, fast, un-paranoid app — and it is why this screen
     can show a lot without any consent record existing. The moment a screen
     here wants a customer's NAME, the answer is a support session (§4), not a
     wider envelope.
  */
  import OpsPanel from '../../lib/ops/OpsPanel.svelte';
  import Figure from '../../lib/ops/Figure.svelte';
  import Compare from '../../lib/ops/Compare.svelte';
  import Empty from '../../lib/ops/Empty.svelte';
  import ToneDot from '../../lib/ops/ToneDot.svelte';
  import { registry, opsClock, supportState, consoleLinks } from '../../lib/ops/registry.svelte.js';
  import { attention, verdictTone } from '../../lib/ops/attention.js';
  import { shortCodeOf } from '../../lib/ops/mark.js';
  import {
    money, moneyShort, microMoney, bytes, bytesRate, count, plural,
    ago, agoLong, dateOnly, hours as fmtHours, hoursSince, share, toMs, until, DASH
  } from '../../lib/ops/format.js';

  let { tenantId } = $props();

  const t = $derived(registry.tenants.find((x) => x.tenantId === tenantId) || null);
  const attn = $derived(t ? attention(t, opsClock.now) : null);
  const stale = $derived(Boolean(attn?.stale));
  const h = $derived(t?.health || {});
  const u = $derived(t?.usage || {});
  const b = $derived(t?.billing || {});

  const docPct = $derived(typeof h.docPct === 'number' ? h.docPct : null);
  const docTone = $derived(docPct === null ? '' : docPct >= 90 ? 'negative' : docPct >= 75 ? 'warning' : '');
  const wksLeft = $derived.by(() => {
    if (typeof h.docBytes !== 'number' || typeof h.docBytesPerWeek !== 'number' || h.docBytesPerWeek <= 0) return null;
    return (1048576 - h.docBytes) / h.docBytesPerWeek;
  });

  const convoMean = $derived(typeof h.convosAnswered28d === 'number' ? h.convosAnswered28d / 4 : null);

  const priceCents = $derived(typeof t?.plan?.priceCents === 'number' ? t.plan.priceCents : null);
  const aiCents = $derived(typeof u.aiCostMicros30d === 'number' ? Math.round(u.aiCostMicros30d / 10000) : null);
  const aiShare = $derived(share(aiCents, priceCents));

  const grants = $derived((supportState.grants || []).filter((g) => g.tenantId === tenantId));
  const openGrant = $derived(grants.find((g) => g.state === 'open') || null);
  const requests = $derived((supportState.requests || []).filter((r) => r.tenantId === tenantId));

  const links = $derived(t ? consoleLinks(t.placement, t.billing) : []);
  const blockedOn = $derived(Array.isArray(t?.provisioning?.blockedOn) ? t.provisioning.blockedOn : []);
</script>

{#if !t}
  {#if registry.status === 'unwired'}
    <Empty kind="wiring"
           title="no registry is connected"
           body="There is nothing to look this tenant up in yet." />
  {:else}
    <Empty kind="world"
           title="no such tenant"
           body="Nothing in the registry has that id."
           />
  {/if}
{:else}
  <header class="head">
    <p class="ops-eyebrow"><a class="back" href="#/ops">fleet</a></p>
    <div class="titlerow">
      <h1 class="ops-h1 ops-trunc" title={t.identity?.businessName}>{t.identity?.businessName || t.tenantId}</h1>
      <span class="ops-pill" data-tone={verdictTone(attn.verdict)}>
        <ToneDot tone={verdictTone(attn.verdict)} />{attn.verdict}
      </span>
      {#if openGrant}
        <span class="ops-pill" data-tone="cobalt">support session open</span>
      {/if}
    </div>
    <p class="ops-sub">
      <span class="ops-mono">{shortCodeOf(t)}</span>
      <span class="sep">·</span>{t.identity?.trade || 'trade not set'}
      <span class="sep">·</span>{t.identity?.timezone || 'timezone not set'}
      <span class="sep">·</span>on since {dateOnly(t.identity?.createdAt)}
    </p>
  </header>

  <!-- ── THE DARK BANNER ────────────────────────────────────────────────
       Placed above everything, because everything below it is a claim about
       a moment that has passed. §3.1's absence rule is not only a sort
       order: a detail screen that renders three-day-old numbers in the same
       ink as live ones is the same lie told more precisely. -->
  {#if stale}
    <div class="ops-banner" data-tone="negative" style="margin-bottom: var(--ops-s-4)">
      <span>
        <strong>{t.report?.lastReportAt ? `no report for ${fmtHours(hoursSince(t.report.lastReportAt, opsClock.now))}` : 'this tenant has never reported'}.</strong>
        Every number below is from
        {t.report?.lastReportAt ? agoLong(t.report.lastReportAt, opsClock.now) : 'nowhere'} and may
        no longer be true. Check the emitter before you read anything here as current.
      </span>
    </div>
  {/if}

  <div class="ops-stack">

    <!-- ═══ HEALTH — what is wrong ═════════════════════════════════════ -->
    <OpsPanel title="Health" meta={attn.top ? attn.top.phrase : 'nothing flagged'}>
      <div class="grid">
        <!-- The ceiling. The one number that ends the business the same
             afternoon, so it is first and it is the full four positions. -->
        <Figure label="document against the 1 MiB ceiling"
                level={bytes(h.docBytes)}
                share={docPct}
                rate={typeof h.docBytesPerWeek === 'number' ? bytesRate(h.docBytesPerWeek) : ''}
                projection={wksLeft !== null && wksLeft < 52 ? `full in ~${Math.max(1, Math.round(wksLeft))} wks` : ''}
                tone={docTone}
                {stale}
                title="every write in their app fails at 100%" />

        <Compare label="conversations answered per week"
                 from={convoMean === null ? DASH : Math.round(convoMean)}
                 to={typeof h.convosAnswered7d === 'number' ? h.convosAnswered7d : DASH}
                 unit="/wk"
                 baseline={typeof h.convosAnswered28d === 'number' ? `${h.convosAnswered28d} in 28d` : ''}
                 {stale} />

        <Figure label="oldest staged send waiting on a human"
                level={typeof h.stagedSendOldestHours === 'number' ? fmtHours(h.stagedSendOldestHours) : DASH}
                tone={typeof h.stagedSendOldestHours === 'number' && h.stagedSendOldestHours >= 48 ? 'negative' : ''}
                projection="the covenant's counter-metric"
                {stale} />

        <Figure label="owner last wrote"
                level={h.lastOwnerWriteAt ? ago(h.lastOwnerWriteAt, opsClock.now) : DASH}
                projection={h.lastOwnerWriteAt ? '' : 'envelope carries no owner-write stamp'}
                {stale} />

        <Figure label="seats active in 7 days"
                level={typeof h.seatsActive7d === 'number' ? count(h.seatsActive7d) : DASH}
                projection={h.seatsActive7d === 1 ? 'never rolled out to the crew' : ''}
                {stale} />

        <Figure label="days to the second paid invoice"
                level={h.secondPaidInvoiceAt && h.firstInvoiceAt
                  ? count(Math.round((new Date(h.secondPaidInvoiceAt).getTime() - new Date(h.firstInvoiceAt).getTime()) / 86400000))
                  : (h.secondPaidInvoiceAt ? DASH : 'not yet')}
                projection="target is inside 14"
                {stale} />

        <Figure label="their aged receivable"
                level={moneyShort(h.arOver45Cents)}
                shareText={typeof h.arCents === 'number' && typeof h.arOver45Cents === 'number'
                  ? `of ${moneyShort(h.arCents)} open` : ''}
                projection="over 45 days"
                {stale} />

        <Figure label="jobs open · done in 7 days"
                level={`${typeof h.jobsOpen === 'number' ? count(h.jobsOpen) : DASH} · ${typeof h.jobsDone7d === 'number' ? count(h.jobsDone7d) : DASH}`}
                {stale} />
      </div>

      {#if attn.signals.length}
        <div class="signals">
          <p class="sig-cap">why it is ranked where it is</p>
          <ul class="sig-list">
            {#each attn.signals as s (s.signal)}
              <li class="sig">
                <ToneDot tone={s.tone} />
                <span class="sig-phrase">{s.phrase}</span>
                <span class="sig-detail ops-trunc" title={s.detail}>{s.detail}</span>
                {#if s.approx}<span class="ops-pill" title="scored on a proxy — see attention.js">approximate</span>{/if}
                <span class="sig-score ops-num">{Math.round(s.score)}</span>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </OpsPanel>

    <!-- ═══ USAGE & COST — what it costs ═══════════════════════════════ -->
    <OpsPanel title="Usage & cost" meta="last 30 days">
      <div class="grid">
        <Figure label="ai spend"
                level={microMoney(u.aiCostMicros30d)}
                share={aiShare}
                shareText={aiShare !== null ? `${Math.round(aiShare)}% of price` : ''}
                tone={aiShare === null ? '' : aiShare >= 60 ? 'negative' : aiShare >= 40 ? 'warning' : ''}
                projection={typeof u.aiCalls30d === 'number' ? `${count(u.aiCalls30d)} calls` : ''}
                {stale} />
        <Figure label="texts out · in"
                level={`${count(u.smsOut30d)} · ${count(u.smsIn30d)}`}
                projection={typeof u.smsBlocked30d === 'number' && u.smsBlocked30d > 0
                  ? `${count(u.smsBlocked30d)} blocked by carriers` : ''}
                tone={typeof u.smsBlocked30d === 'number' && u.smsBlocked30d > 0 ? 'negative' : ''}
                {stale} />
        <Figure label="invoices issued" level={count(u.invoicesIssued30d)} {stale} />
        <Figure label="active clients" level={count(u.activeClients30d)} {stale} />
        <Figure label="storage" level={bytes(u.storageBytes)} {stale} />
        <Figure label="function invocations" level={count(u.fnInvocations30d)} {stale} />
      </div>

      <!-- CONTRIBUTION, and what it is still missing. §2.6: "the number Sam
           actually needs is contribution per tenant per month, and the
           console is the only place it can be computed." It is deliberately
           NOT computed from a partial set here — a contribution figure with
           an invented support cost in it is worse than no figure, because it
           will be believed. -->
      <div class="contrib">
        <div class="ops-kv">
          <span class="ops-kv-k">price in</span>
          <span class="ops-kv-v">{money(priceCents)}</span>
        </div>
        <div class="ops-kv">
          <span class="ops-kv-k">ai out</span>
          <span class="ops-kv-v" data-tone={aiShare !== null && aiShare >= 40 ? 'warning' : undefined}>
            {aiCents === null ? DASH : '-' + money(aiCents)}
          </span>
        </div>
        <div class="ops-kv">
          <span class="ops-kv-k">support minutes out</span>
          <span class="ops-kv-v" data-tone="muted">not metered yet</span>
        </div>
        <div class="ops-kv">
          <span class="ops-kv-k">infrastructure out</span>
          <span class="ops-kv-v" data-tone="muted">not metered yet</span>
        </div>
        <div class="ops-kv">
          <span class="ops-kv-k">contribution</span>
          <span class="ops-kv-v" data-tone="muted">unavailable</span>
        </div>
      </div>
      <p class="note">
        Contribution stays blank until support minutes and infrastructure are metered. The
        readiness register puts contribution near $460/yr on $1,068 of revenue with support the
        dominant cost and a tripwire around two hours per tenant per month — a figure computed
        without those two lines would be wrong in exactly the direction that matters.
      </p>
    </OpsPanel>

    <!-- ═══ BILLING — are they paid, and what have we done? ════════════ -->
    <OpsPanel title="Billing" tone={b.state === 'past_due' ? 'warning' : ''}>
      <div class="ops-kv">
        <span class="ops-kv-k">state</span>
        <span class="ops-kv-v">{(b.state || 'unknown').replace(/_/g, ' ')}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">plan</span>
        <span class="ops-kv-v">
          {money(priceCents)} / {t.plan?.term || 'month'}
          {#if t.plan?.lockedPrice}{' · '}price locked{/if}
        </span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">last paid</span>
        <span class="ops-kv-v">{b.lastPaidAt ? `${dateOnly(b.lastPaidAt)} · ${ago(b.lastPaidAt, opsClock.now)}` : DASH}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">past due since</span>
        <span class="ops-kv-v" data-tone={b.pastDueSince ? 'negative' : 'muted'}>
          {b.pastDueSince ? `${dateOnly(b.pastDueSince)} · ${ago(b.pastDueSince, opsClock.now)}` : 'not past due'}
        </span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">lifetime</span>
        <span class="ops-kv-v">{money(b.lifetimeCents)}</span>
      </div>

      <!-- PERMANENT COPY, not a policy doc link. §3.5: "the reason to print
           it on the screen where a human is about to suspend someone is that
           the failure mode is not malice, it is entropy — and the moment
           entropy wins is the moment someone is angry and in a hurry." -->
      <div class="ops-banner" style="margin-top: var(--ops-s-4)">
        <span>
          <strong>Read and export are never gated.</strong> Suspension is a write-path gate only.
          Their customers are never punished for their non-payment: share links, already-minted
          payment links and the STOP keyword keep working in every account state, including
          cancelled.
        </span>
      </div>
    </OpsPanel>

    <!-- ═══ PEOPLE ═════════════════════════════════════════════════════ -->
    <OpsPanel title="People">
      <div class="ops-kv">
        <span class="ops-kv-k">owner</span>
        <span class="ops-kv-v ops-trunc">{t.identity?.ownerName || DASH} · {t.contacts?.ownerEmail || DASH}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">owner phone</span>
        <span class="ops-kv-v">{t.contacts?.ownerPhoneE164 || DASH}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">billing email</span>
        <span class="ops-kv-v ops-trunc">{t.contacts?.billingEmail || t.contacts?.ownerEmail || DASH}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">seats active (7d)</span>
        <span class="ops-kv-v">{typeof h.seatsActive7d === 'number' ? plural(h.seatsActive7d, 'seat') : DASH}</span>
      </div>
      <p class="note">
        These are the tenant's own people. There is no contact detail for any of their
        customers anywhere in this console, and there is no path from this screen to a message —
        the covenant holds at this layer.
      </p>
    </OpsPanel>

    <!-- ═══ SUPPORT HISTORY ════════════════════════════════════════════ -->
    <OpsPanel title="Support history" meta={grants.length ? `${grants.length}` : ''}>
      {#if openGrant}
        <div class="ops-banner" data-tone="cobalt" style="margin-bottom: var(--ops-s-3)">
          <span>
            <strong>{openGrant.scope}</strong> granted by their owner
            {ago(openGrant.grantedAt, opsClock.now)} ago, expires {ago(openGrant.expiresAt, opsClock.now) === 'just now' ? 'imminently' : ''}
            <span class="ops-num">{dateOnly(openGrant.expiresAt)}</span>.
            {openGrant.reads ?? 0} reads, {openGrant.writes ?? 0} writes so far.
          </span>
        </div>
      {/if}
      {#if requests.length}
        {#each requests as r (r.id)}
          <div class="ops-kv">
            <span class="ops-kv-k">awaiting their consent</span>
            <span class="ops-kv-v ops-trunc" title={r.reason}>{r.scope} · {r.requestedHours}h · asked {ago(r.requestedAt, opsClock.now)} ago</span>
          </div>
        {/each}
      {/if}
      {#if grants.length === 0 && requests.length === 0}
        <Empty kind="resting"
               title="no one has ever looked at this tenant's data"
               body="That is the resting state and it is the correct one. Access is minted by a
                     grant their owner writes, in their own app, with a clock on it — this console
                     holds no standing credential to their project." />
      {:else}
        <ul class="hist">
          {#each grants as g (g.id)}
            <li class="hist-row">
              <ToneDot tone={g.state === 'open' ? 'cobalt' : 'muted'} />
              <span class="h-scope ops-mono">{g.scope}</span>
              <span class="h-why ops-trunc" title={g.reason}>{g.reason}</span>
              <span class="h-when ops-num">{ago(g.grantedAt, opsClock.now)}</span>
              <span class="h-counts ops-num">{g.reads ?? 0}r / {g.writes ?? 0}w</span>
            </li>
          {/each}
        </ul>
      {/if}
      <p class="note">
        The tenant sees these same records in their own app — the same rows, not a summary. If
        their copy were a summary they would eventually find the difference, and finding it is
        worse than never having offered it.
      </p>
    </OpsPanel>

    <!-- ═══ NOTES ══════════════════════════════════════════════════════ -->
    <OpsPanel title="Notes">
      <Empty kind="wiring"
             title="notes are not wired yet"
             body="CP-5 owns the write path. Nothing here is a private channel: under PIPEDA the
                   owner is an identifiable individual and these notes are personal information in
                   Sam's custody, so they are subject to an access request and they are surfaced
                   in the tenant's own support-history screen. Write them accordingly." />
    </OpsPanel>

    <!-- ═══ PLACEMENT & LINKS ══════════════════════════════════════════ -->
    <OpsPanel title="Placement">
      <div class="ops-kv">
        <span class="ops-kv-k">mode</span>
        <span class="ops-kv-v">{t.placement?.mode || DASH}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">project</span>
        <span class="ops-kv-v ops-mono ops-trunc">{t.placement?.projectId || DASH}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">region</span>
        <span class="ops-kv-v">{t.placement?.region || DASH}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">tenant id</span>
        <span class="ops-kv-v ops-mono">{t.tenantId}</span>
      </div>
      <div class="ops-kv">
        <span class="ops-kv-k">report identity</span>
        <span class="ops-kv-v ops-mono ops-trunc" title={t.report?.serviceAccountEmail}>{t.report?.serviceAccountEmail || DASH}</span>
      </div>
      {#if links.length}
        <div class="links">
          {#each links as l (l.href)}
            <a class="ops-btn" href={l.href} target="_blank" rel="noopener noreferrer">{l.label}</a>
          {/each}
        </div>
      {/if}
      <p class="note">
        Every link above is computed from <span class="ops-mono">placement</span> at render time.
        No project id is stored anywhere else on this record — that is what lets a tenant move
        from their own project into shared infrastructure as four field edits instead of a
        migration, and what keeps their support history and audit trail attached to them when
        they do.
      </p>
      {#if blockedOn.length}
        <div class="ops-banner" data-tone="warning" style="margin-top: var(--ops-s-3)">
          <span><strong>setup incomplete.</strong> {blockedOn.join(' · ')} —
            <a class="inline-link" href="#/ops/provision">the provisioning checklist</a>.</span>
        </div>
      {/if}
    </OpsPanel>
  </div>
{/if}

<style>
  .head { margin-bottom: var(--ops-s-4); }
  .titlerow {
    display: flex;
    align-items: center;
    gap: var(--ops-s-3);
    flex-wrap: wrap;
    min-width: 0;
  }
  .back { color: var(--ops-ink-3); text-decoration: none; }
  .back:hover { color: var(--ops-ink-1); }
  .sep { color: var(--ops-ink-4); margin: 0 6px; }

  /* Figures sit on an auto-fitting grid rather than a fixed column count:
     the number of health figures is not the same for every tenant (a
     never-reported tenant has fewer), and a fixed grid leaves holes. */
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
    gap: var(--ops-s-5) var(--ops-s-5);
  }
  @media (max-width: 720px) {
    .grid { grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--ops-s-4); }
  }

  .signals { margin-top: var(--ops-s-5); border-top: 1px solid var(--ops-line); padding-top: var(--ops-s-3); }
  .sig-cap { margin: 0 0 var(--ops-s-2); font-size: var(--ops-t-label); color: var(--ops-ink-4); }
  .sig-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .sig {
    display: grid;
    grid-template-columns: 6px minmax(0, 1.1fr) minmax(0, 2fr) auto auto;
    align-items: center;
    gap: var(--ops-s-3);
    padding: 7px 0;
    border-bottom: 1px solid var(--ops-line);
  }
  .sig:last-child { border-bottom: 0; }
  .sig-phrase { font-size: var(--ops-t-sm); font-weight: 500; color: var(--ops-ink-1); }
  .sig-detail { font-size: var(--ops-t-label); color: var(--ops-ink-4); }
  .sig-score { font-size: var(--ops-t-label); color: var(--ops-ink-3); justify-self: end; }
  @media (max-width: 720px) {
    /* The detail sentence is the first thing to go on a phone — the phrase
       and the score are the row; the explanation is available on tap via the
       title attribute and on the desktop screen. */
    .sig { grid-template-columns: 6px minmax(0, 1fr) auto; }
    .sig-detail { display: none; }
  }

  .contrib { margin-top: var(--ops-s-5); border-top: 1px solid var(--ops-line); padding-top: var(--ops-s-2); }

  .note {
    margin: var(--ops-s-3) 0 0;
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-4);
    max-width: 92ch;
  }

  .hist { list-style: none; margin: 0; padding: 0; }
  .hist-row {
    display: grid;
    grid-template-columns: 6px auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: var(--ops-s-3);
    padding: 8px 0;
    border-bottom: 1px solid var(--ops-line);
    font-size: var(--ops-t-sm);
  }
  .hist-row:last-child { border-bottom: 0; }
  .h-scope { font-size: var(--ops-t-label); color: var(--ops-ink-1); }
  .h-why { color: var(--ops-ink-3); font-size: var(--ops-t-label); }
  .h-when, .h-counts { font-size: var(--ops-t-label); color: var(--ops-ink-4); }
  @media (max-width: 720px) {
    .hist-row { grid-template-columns: 6px minmax(0, 1fr) auto; }
    .h-counts { display: none; }
  }

  .links { display: flex; flex-wrap: wrap; gap: var(--ops-s-2); margin-top: var(--ops-s-4); }
  .links a { text-decoration: none; }

  .inline-link { color: var(--ops-accent); text-decoration: none; }
  .inline-link:hover { text-decoration: underline; }
</style>
