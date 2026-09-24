<script>
  import { tick } from 'svelte';
  import { drills, openJob, openClient, openInvoice, openLead, openQuote, openCommercial, openCleaner, openSales, openOwner, openReports, openWeek, openMonth, openContractorBatch, openCampaign } from './drills.svelte.js';
  import { route } from './router.svelte.js';
  import ErrorBoundary from './ErrorBoundary.svelte';

  // ─── Failure containment ──────────────────────────────────────────────
  // A drill dies one of two ways, and both used to cost more than the drill:
  //
  //   1. The chunk never arrives — a deploy swept the old hashed URLs while
  //      this tab sat open, or the phone dropped off the network between
  //      taps. An earlier pass caught this, toasted, and released the slot.
  //      Honest, but the toast pointed at nothing: the row was tapped and
  //      the sheet the user asked for just… never appeared. Now the
  //      rejection lands in the {#await}'s {:catch} and renders an
  //      ErrorBoundary panel WHERE THE SHEET WAS GOING TO BE — Try again
  //      remounts the block (which re-runs the import), Back releases the
  //      slot, and being offline gets its own wording inside the panel.
  //
  //   2. The chunk arrived and the drill THREW while rendering or in an
  //      effect. Un-contained, that error climbs out of the drill subtree
  //      and can take the whole app root with it — one broken drill, every
  //      route blank. Each mounted drill is therefore wrapped in an
  //      ErrorBoundary (<svelte:boundary> underneath): the crash becomes a
  //      sheet-shaped recovery panel, Try again remounts the subtree, Close
  //      releases the slot, and the boundary frees any scroll lock a
  //      half-mounted sheet orphaned on its way down.
  //
  // Both nets file what happened with window.__cwcErrors (main.js), so the
  // owner's copy-out report includes drill failures without a toast or a
  // console in sight.
  //
  // A slot is the one field on `drills` holding a drill's open state, plus
  // the value that means "closed". Every recovery path above is expressed
  // in terms of it.
  const slot = (key, empty = null) => ({
    get: () => drills[key],
    set: (v) => { drills[key] = v; },
    empty
  });

  const S = {
    job:        slot('jobId'),
    client:     slot('clientId'),
    invoice:    slot('invoiceId'),
    lead:       slot('leadId'),
    quote:      slot('quoteId'),
    commercial: slot('commercialId'),
    cleaner:    slot('cleanerKey'),
    sales:      slot('salesKey'),
    owner:      slot('ownerOpen', false),
    reports:    slot('reportsOpen', false),
    week:       slot('weekOpen', false),
    month:      slot('monthOpen', false),
    batch:      slot('contractorBatchId'),
    campaign:   slot('campaignId')
  };

  // What each drill is called when its panel has to apologise — lowercase,
  // as it reads mid-sentence ("Couldn't open job details").
  const LABEL = {
    job: 'job details',      client: 'client details', invoice: 'invoice details',
    lead: 'lead details',    quote: 'quote details',   commercial: 'project details',
    cleaner: 'crew details', sales: 'sales details',   owner: 'the profit view',
    reports: 'reports',      week: 'the week view',    month: 'the month view',
    batch: 'batch details',  campaign: 'campaign details'
  };

  // Consecutive chunk-load failures per drill kind. Retry REMOUNTS the whole
  // block, so each failure panel is a fresh component instance — this count,
  // handed in as `attempt`, is what lets the second panel say "trying again
  // didn't fix it" instead of promising the same fix forever. Cleared the
  // moment a chunk actually arrives. Deliberately not $state: it is read
  // once while a panel is being constructed, never live on screen.
  const failCount = {};

  function close(kind) {
    S[kind].set(S[kind].empty);
  }

  // Re-arm a failed drill: empty the slot, wait a tick so the {#if} block
  // genuinely unmounts, then put the value back — the remount re-runs the
  // {#await} import. Reading the slot at CALL time also means Retry follows
  // the user: if they tapped a different row while the panel was up, retry
  // opens the row they want now, not the one that failed first.
  async function reopen(kind) {
    const s = S[kind];
    const v = s.get();
    if (v == null || v === s.empty) return;
    failCount[kind] = (failCount[kind] || 0) + 1;
    s.set(s.empty);
    await tick();
    s.set(v);
  }

  // ─── Drill code-splitting ───
  // The 14 drills were HALF the eager bundle (Cleaner/Job/Quote drills are
  // 50-66K of source each). Each now loads as its own chunk the first time
  // it opens; the browser module cache makes every subsequent open
  // synchronous. Mounting only-when-open also means closed drills cost
  // zero reactive work.
  const rawLoaders = [];
  function loader(kind, importer) {
    rawLoaders.push(importer);
    return () => importer().then((m) => { failCount[kind] = 0; return m; });
  }

  const loadJob        = loader('job',        () => import('./JobDrill.svelte'));
  const loadClient     = loader('client',     () => import('./ClientDrill.svelte'));
  const loadInvoice    = loader('invoice',    () => import('./InvoiceDrill.svelte'));
  const loadLead       = loader('lead',       () => import('./LeadDrill.svelte'));
  const loadQuote      = loader('quote',      () => import('./QuoteDrill.svelte'));
  const loadCommercial = loader('commercial', () => import('./CommercialDrill.svelte'));
  const loadCleaner    = loader('cleaner',    () => import('./CleanerDrill.svelte'));
  const loadSales      = loader('sales',      () => import('./SalesDrill.svelte'));
  const loadOwner      = loader('owner',      () => import('./OwnerDrill.svelte'));
  const loadReports    = loader('reports',    () => import('./ReportsDrill.svelte'));
  const loadWeek       = loader('week',       () => import('./WeekDrill.svelte'));
  const loadMonth      = loader('month',      () => import('./MonthDrill.svelte'));
  const loadBatch      = loader('batch',      () => import('./ContractorBatchDrill.svelte'));
  const loadCampaign   = loader('campaign',   () => import('./CampaignDrill.svelte'));

  // Idle warm-up (called by App.svelte after routes finish preloading) —
  // pulls every drill chunk into the module cache so the FIRST drill open
  // is as instant as the tenth. Kills the blank beat code-splitting added.
  // Uses the RAW importers on purpose: a warm-up miss is invisible and must
  // stay that way — a failure panel for a drill nobody opened would be
  // noise, and the guarded path gets its real chance on the actual tap.
  //
  // A FEW AT A TIME, not all fourteen at once. These are the biggest chunks
  // in the build (CampaignDrill 75 KB, ClientDrill 79 KB, SalesDrill 57 KB)
  // and they were fired in one breath onto the same pipe the operator's own
  // Firestore reads are on — on LTE the data the dashboard is waiting for
  // lost that race to code nobody had asked for yet. The batch loop below is
  // the load-bearing half; the Save-Data check is a bonus for Android, since
  // navigator.connection does not exist on iOS Safari at all.
  if (typeof window !== 'undefined') {
    window.__warmDrills = async () => {
      const c = navigator.connection;
      if (c?.saveData || /2g/.test(c?.effectiveType || '')) return;
      const BATCH = 3;
      for (let i = 0; i < rawLoaders.length; i += BATCH) {
        await Promise.all(rawLoaders.slice(i, i + BATCH).map((load) => load().catch(() => {})));
      }
    };
  }

  // ─── Deep-linking ─────────────────────────────────────────────────────
  // The hash router exposes route.query. Any of these keys auto-opens its
  // drill on mount or when the URL changes:
  //   ?job=42  ?client=51  ?invoice=12  ?lead=7  ?quote=3
  //   ?commercial=2  ?cleaner=duk  ?owner=1  ?reports=1
  // After opening, we strip the param from the URL so back-button works.
  function stripDrillParams() {
    const next = { ...route.query };
    let dirty = false;
    for (const k of ['job', 'client', 'invoice', 'lead', 'quote', 'commercial', 'cleaner', 'sales', 'owner', 'reports', 'week', 'month', 'batch', 'campaign']) {
      if (k in next) { delete next[k]; dirty = true; }
    }
    if (!dirty) return;
    const qs = new URLSearchParams(next).toString();
    const target = '#' + route.pathname + (qs ? '?' + qs : '');
    // Carry the state forward instead of nulling it. Three owners now stamp
    // markers on history entries — the drill back-stop (drills.svelte.js
    // `cwcDrillStop`), Comms' conversation pane (`cwcComms`) and the overlay
    // kernel's sheet contract (Modal.svelte `cwcSheet`) — and each one reads
    // its own marker back off the CURRENT entry to decide whether a Back
    // press is theirs. Wiping the state here while a deep link tidies the URL
    // would silently disarm whichever contract was standing, and the press
    // that should have closed the sheet would leave the page instead. The
    // router's own strip already does exactly this (router.svelte.js:116).
    history.replaceState(history.state, '', target);
    // Manually keep route.query consistent — replaceState doesn't fire hashchange.
    route.query = next;
  }

  $effect(() => {
    const q = route.query;
    if (!q) return;
    const asNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
    const ops = [
      ['job',        (v) => { const n = asNum(v); if (n != null) openJob(n); }],
      ['client',     (v) => { const n = asNum(v); if (n != null) openClient(n); }],
      ['invoice',    (v) => { const n = asNum(v); if (n != null) openInvoice(n); }],
      ['lead',       (v) => { const n = asNum(v); if (n != null) openLead(n); }],
      ['quote',      (v) => { const n = asNum(v); if (n != null) openQuote(n); }],
      ['commercial', (v) => { const n = asNum(v); if (n != null) openCommercial(n); }],
      ['cleaner',    (v) => { if (v) openCleaner(String(v).toLowerCase().trim()); }],
      ['sales',      (v) => { if (v) openSales(String(v).toLowerCase().trim()); }],
      ['owner',      (_) => { openOwner(); }],
      ['reports',    (_) => { openReports(); }],
      ['week',       (v) => { openWeek(asNum(v) || 0); }],
      ['month',      (v) => { openMonth(asNum(v) || 0); }],
      ['batch',      (v) => { if (v) openContractorBatch(String(v)); }],
      ['campaign',   (v) => { if (v) openCampaign(String(v)); }]
    ];
    let handled = false;
    for (const [key, fn] of ops) {
      if (q[key] != null && q[key] !== '') { fn(q[key]); handled = true; }
    }
    if (handled) stripDrillParams();
  });
</script>

{#snippet failPanel(e, kind)}
  <!-- The chunk never arrived. Same panel a crash gets, fed the caught
       rejection directly — ErrorBoundary tells "not downloaded" apart from
       "offline" apart from a real bug, and files it with the session log. -->
  <ErrorBoundary
    variant="sheet"
    label={LABEL[kind]}
    error={e}
    attempt={failCount[kind] || 0}
    onretry={() => reopen(kind)}
    onclose={() => close(kind)}
    closeLabel="Back"
  />
{/snippet}

{#if drills.jobId !== null}
  {#await loadJob() then M}
    <ErrorBoundary variant="sheet" label={LABEL.job} onclose={() => close('job')}>
      <M.default bind:jobId={() => drills.jobId, (v) => drills.jobId = v} onClient={openClient} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'job')}
  {/await}
{/if}
{#if drills.clientId !== null}
  {#await loadClient() then M}
    <ErrorBoundary variant="sheet" label={LABEL.client} onclose={() => close('client')}>
      <M.default
        bind:clientId={() => drills.clientId, (v) => drills.clientId = v}
        onJob={openJob} onInvoice={openInvoice} onQuote={openQuote} onCommercial={openCommercial}
      />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'client')}
  {/await}
{/if}
{#if drills.invoiceId !== null}
  {#await loadInvoice() then M}
    <ErrorBoundary variant="sheet" label={LABEL.invoice} onclose={() => close('invoice')}>
      <M.default bind:invoiceId={() => drills.invoiceId, (v) => drills.invoiceId = v} onClient={openClient} onJob={openJob} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'invoice')}
  {/await}
{/if}
{#if drills.leadId !== null}
  {#await loadLead() then M}
    <ErrorBoundary variant="sheet" label={LABEL.lead} onclose={() => close('lead')}>
      <M.default bind:leadId={() => drills.leadId, (v) => drills.leadId = v} onClient={openClient} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'lead')}
  {/await}
{/if}
{#if drills.quoteId !== null}
  {#await loadQuote() then M}
    <ErrorBoundary variant="sheet" label={LABEL.quote} onclose={() => close('quote')}>
      <M.default bind:quoteId={() => drills.quoteId, (v) => drills.quoteId = v} onClient={openClient} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'quote')}
  {/await}
{/if}
{#if drills.commercialId !== null}
  {#await loadCommercial() then M}
    <ErrorBoundary variant="sheet" label={LABEL.commercial} onclose={() => close('commercial')}>
      <M.default bind:commercialId={() => drills.commercialId, (v) => drills.commercialId = v} onClient={openClient} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'commercial')}
  {/await}
{/if}
{#if drills.cleanerKey !== null}
  {#await loadCleaner() then M}
    <ErrorBoundary variant="sheet" label={LABEL.cleaner} onclose={() => close('cleaner')}>
      <M.default bind:cleanerKey={() => drills.cleanerKey, (v) => drills.cleanerKey = v} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'cleaner')}
  {/await}
{/if}
{#if drills.salesKey !== null}
  {#await loadSales() then M}
    <ErrorBoundary variant="sheet" label={LABEL.sales} onclose={() => close('sales')}>
      <M.default bind:salesKey={() => drills.salesKey, (v) => drills.salesKey = v} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'sales')}
  {/await}
{/if}
{#if drills.ownerOpen}
  {#await loadOwner() then M}
    <ErrorBoundary variant="sheet" label={LABEL.owner} onclose={() => close('owner')}>
      <M.default bind:open={() => drills.ownerOpen, (v) => drills.ownerOpen = v} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'owner')}
  {/await}
{/if}
{#if drills.reportsOpen}
  {#await loadReports() then M}
    <ErrorBoundary variant="sheet" label={LABEL.reports} onclose={() => close('reports')}>
      <M.default bind:open={() => drills.reportsOpen, (v) => drills.reportsOpen = v} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'reports')}
  {/await}
{/if}
{#if drills.weekOpen}
  {#await loadWeek() then M}
    <ErrorBoundary variant="sheet" label={LABEL.week} onclose={() => close('week')}>
      <M.default bind:open={() => drills.weekOpen, (v) => drills.weekOpen = v} anchor={drills.weekAnchor} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'week')}
  {/await}
{/if}
{#if drills.monthOpen}
  {#await loadMonth() then M}
    <ErrorBoundary variant="sheet" label={LABEL.month} onclose={() => close('month')}>
      <M.default bind:open={() => drills.monthOpen, (v) => drills.monthOpen = v} anchor={drills.monthAnchor} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'month')}
  {/await}
{/if}
{#if drills.contractorBatchId !== null}
  {#await loadBatch() then M}
    <ErrorBoundary variant="sheet" label={LABEL.batch} onclose={() => close('batch')}>
      <M.default bind:contractorBatchId={() => drills.contractorBatchId, (v) => drills.contractorBatchId = v} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'batch')}
  {/await}
{/if}
{#if drills.campaignId !== null}
  {#await loadCampaign() then M}
    <ErrorBoundary variant="sheet" label={LABEL.campaign} onclose={() => close('campaign')}>
      <M.default bind:campaignId={() => drills.campaignId, (v) => drills.campaignId = v} />
    </ErrorBoundary>
  {:catch e}
    {@render failPanel(e, 'campaign')}
  {/await}
{/if}
