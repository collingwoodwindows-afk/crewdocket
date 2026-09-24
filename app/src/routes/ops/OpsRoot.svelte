<script>
  /* ═══ THE CONTROL PLANE — the console's root ════════════════════════════
     docs/control-plane.md is the design of record; this is CP-3's shell.

     THREE THINGS HAPPEN HERE AND NOTHING ELSE:
       1. the guard decides whether this browser paints anything at all,
       2. the chrome — one header, one nav, the safe-area law,
       3. the section switch.

     ── THE FAILURE MODE IS A 404 ───────────────────────────────────────────
     A denied visitor gets the same page a typo gets. Not "forbidden", not
     "you need operator access", not a login prompt: those all confirm that
     an operator console exists at this address, to exactly the person who
     should not learn it. Signed out, wrong claim, and no-Firebase are one
     state here for the same reason (see guard.svelte.js).

     ── THIS IS NOT WIRED INTO THE TENANT APP, ON PURPOSE ───────────────────
     Nothing in v2's nav, command palette or route table points here, and
     nothing in this directory edits a file that could. The console is a
     separate app on a separate origin in a separate Firebase project
     (§1.1); it lives under v2/src today only because that is where this
     build lands, and the whole of lib/ops + routes/ops is a directory move
     away from `control/` — no import in either directory reaches into the
     product.
  */
  import { onMount } from 'svelte';
  import '../../lib/ops/ops.css';
  import { opsAccess, startOpsGuard, previewRequested } from '../../lib/ops/guard.svelte.js';
  import { opsRoute, startOpsRoute, opsHref } from '../../lib/ops/route.svelte.js';
  import { registry, startOpsClock, loadPreview } from '../../lib/ops/registry.svelte.js';

  import Fleet from './Fleet.svelte';
  import Tenant from './Tenant.svelte';
  import Support from './Support.svelte';
  import Log from './Log.svelte';
  import Provision from './Provision.svelte';
  import Broadcast from './Broadcast.svelte';

  const NAV = [
    { key: 'fleet', label: 'fleet' },
    { key: 'support', label: 'support' },
    { key: 'log', label: 'log' },
    { key: 'provision', label: 'provisioning' },
    { key: 'broadcast', label: 'broadcast' }
  ];

  let preview = $state(false);

  onMount(() => {
    const stopRoute = startOpsRoute();
    const stopGuard = startOpsGuard();
    const stopClock = startOpsClock();

    // Dev-only design harness.
    //
    // THE `import.meta.env.DEV &&` IS LOAD-BEARING AND MUST NOT BE "TIDIED"
    // INTO `previewRequested` ALONE. That is what this line used to be, on
    // the reasoning — written into this comment and into guard.svelte.js —
    // that `previewRequested()` already returns false in a production build
    // so the bundler would drop the branch and the fixture with it.
    //
    // IT DID NOT. The first real build of this app (2026-08-03) emitted
    // `assets/fixture-*.js` into the production bundle: rollup splits a
    // dynamic import eagerly and will only drop the chunk if it can prove the
    // call site is unreachable, which it cannot do through a function call in
    // another module. So nine invented tenants were shipping inside a console
    // whose entire job is to be believed about other people's businesses.
    //
    // Written as a literal `false &&` after substitution, the whole block —
    // and the chunk behind it — is removed. Verified by grepping the output
    // for `fixture`, not by reading this comment.
    if (import.meta.env.DEV && previewRequested(opsRoute.query)) {
      preview = true;
      import('../../lib/ops/fixture.js').then((f) => {
        loadPreview({
          tenants: f.previewTenants(),
          entries: f.previewLog(),
          grants: f.previewGrants(),
          requests: f.previewRequests()
        });
      });
    }

    return () => { stopRoute(); stopGuard(); stopClock(); };
  });

  const visible = $derived(preview || opsAccess.state === 'granted');
  const notFound = $derived(!preview && opsAccess.state === 'denied');
  const section = $derived(opsRoute.section);
</script>

{#if notFound}
  <!-- Deliberately generic. It says nothing about permissions, nothing about
       what lives at this path, and it links to the one place every reader of
       it is entitled to be. -->
  <div class="nf">
    <h1 class="nf-title">Page not found</h1>
    <p class="nf-body">There's nothing at <code>{opsRoute.section === 'fleet' ? '/ops' : '/ops/' + opsRoute.section}</code>.</p>
    <a class="nf-link" href="#/dashboard">Back to the dashboard</a>
  </div>
{:else if visible}
  <div class="ops-app">
    <header class="ops-top">
      <div class="ops-top-in">
        <a class="brand" href={opsHref('fleet')}>
          <span class="brand-tick" aria-hidden="true"></span>
          <span class="brand-name">control plane</span>
        </a>
        <nav class="nav" aria-label="control plane sections">
          {#each NAV as item (item.key)}
            <a class="nav-link"
               href={opsHref(item.key)}
               aria-current={section === item.key || (item.key === 'fleet' && section === 'tenant') ? 'page' : undefined}
               >{item.label}</a>
          {/each}
        </nav>
        <span class="who ops-trunc" title={opsAccess.operator?.email || ''}>
          {preview ? 'preview' : (opsAccess.operator?.email || '')}
        </span>
      </div>
    </header>

    <main class="ops-main">
      {#if preview}
        <!-- Standing, not dismissible. A console that can render invented
             numbers without saying so is a console that can lie without a
             bug — and this one is meant to be looked at while decisions get
             made about other people's businesses. -->
        <div class="ops-banner" data-tone="warning" style="margin-bottom: var(--ops-s-4)">
          <span><strong>preview — invented data.</strong> Nine fixture tenants exercising every
          state the screens have to render. No registry is connected; nothing here is a
          real business, and no action on this screen does anything.</span>
        </div>
      {:else if registry.source !== 'live'}
        <div class="ops-banner" data-tone="warning" style="margin-bottom: var(--ops-s-4)">
          <span><strong>the registry is not connected to this build.</strong> CP-1 (registry +
          ingest) has not been attached, so every screen below is showing its empty state
          rather than an empty fleet.</span>
        </div>
      {/if}

      {#if section === 'fleet'}
        <Fleet />
      {:else if section === 'tenant'}
        <Tenant tenantId={opsRoute.tenantId} />
      {:else if section === 'support'}
        <Support />
      {:else if section === 'log'}
        <Log />
      {:else if section === 'provision'}
        <Provision />
      {:else if section === 'broadcast'}
        <Broadcast />
      {:else}
        <div class="ops-empty">
          <span class="ops-empty-title">No such section</span>
          <p class="ops-empty-body">
            <a class="inline-link" href={opsHref('fleet')}>Back to the fleet</a>
          </p>
        </div>
      {/if}
    </main>
  </div>
{:else}
  <!-- 'checking'. Deliberately blank: painting a skeleton of the console
       before the guard has answered would show its shape to someone who is
       about to be told this page does not exist. -->
  <div class="ops-boot" aria-hidden="true"></div>
{/if}

<style>
  /* ── The top bar ────────────────────────────────────────────────────────
     Sticky, hairline-ruled, and it PAYS THE INSETS on three edges: it is
     fixed to the top of the viewport, so on a notched phone the wordmark
     renders under the clock without them, and in landscape the first nav
     item renders under the cutout. Those insets resolve to 0px in a resized
     desktop browser, which is exactly why this is reasoned about in the CSS
     rather than checked by looking (app.css, THE INSET LAW). */
  .ops-top {
    position: sticky;
    top: 0;
    z-index: 20;
    background: color-mix(in srgb, var(--ops-bg-0) 92%, transparent);
    backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--ops-line);
    padding-top: var(--ops-safe-t);
  }
  .ops-top-in {
    max-width: 1400px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    gap: var(--ops-s-4);
    min-height: 52px;
    padding: 0 calc(var(--ops-s-5) + var(--ops-safe-r)) 0 calc(var(--ops-s-5) + var(--ops-safe-l));
  }

  .brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    text-decoration: none;
    flex: none;
  }
  /* The one cobalt mark in the chrome — the same 2px tick the product's
     eyebrow uses, so the console reads as the same house. */
  .brand-tick {
    width: 16px;
    height: 2px;
    border-radius: 2px;
    background: var(--ops-accent);
  }
  .brand-name {
    font-size: var(--ops-t-sm);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ops-ink-1);
  }

  .nav {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .nav::-webkit-scrollbar { display: none; }
  .nav-link {
    padding: 6px 10px;
    border-radius: var(--ops-r-sm);
    font-size: var(--ops-t-sm);
    font-weight: 500;
    color: var(--ops-ink-3);
    text-decoration: none;
    white-space: nowrap;
    position: relative;
  }
  @media (hover: hover) {
    .nav-link:hover { color: var(--ops-ink-1); background: rgba(255, 255, 255, 0.04); }
  }
  .nav-link[aria-current='page'] { color: var(--ops-ink-0); }
  /* A 2px cobalt underline, not a filled pill: the accent marks position,
     it does not become furniture. */
  .nav-link[aria-current='page']::after {
    content: '';
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: -1px;
    height: 2px;
    border-radius: 2px;
    background: var(--ops-accent);
  }
  .nav-link:focus-visible { outline: 2px solid var(--ops-focus); outline-offset: 2px; }

  .who {
    flex: none;
    max-width: 26ch;
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-4);
  }

  @media (max-width: 960px) {
    .ops-top-in {
      padding: 0 calc(var(--ops-s-3) + var(--ops-safe-r)) 0 calc(var(--ops-s-3) + var(--ops-safe-l));
      gap: var(--ops-s-3);
    }
  }
  @media (max-width: 720px) {
    .ops-top-in { flex-wrap: wrap; min-height: 0; padding-top: var(--ops-s-2); }
    .brand { order: 1; }
    .who { order: 2; margin-left: auto; }
    /* The nav takes a full-width scroll strip of its own on a phone rather
       than competing with the wordmark for a 375px line. 44px tall, because
       it is the console's primary navigation and every one of these is a
       thumb target. */
    .nav {
      order: 3;
      width: 100%;
      border-top: 1px solid var(--ops-line);
      padding: 2px 0;
      margin-top: var(--ops-s-2);
    }
    .nav-link { min-height: 44px; display: inline-flex; align-items: center; }
    .nav-link[aria-current='page']::after { bottom: 2px; }
  }

  .inline-link { color: var(--ops-accent); text-decoration: none; }
  .inline-link:hover { text-decoration: underline; }

  /* ── Not found ──────────────────────────────────────────────────────────
     Self-contained styling: this block renders for people who are not
     supposed to be here, and it must not depend on, or hint at, the console's
     stylesheet being loaded. */
  .nf {
    max-width: 560px;
    margin: 0 auto;
    padding: calc(64px + env(safe-area-inset-top, 0px))
             calc(20px + env(safe-area-inset-right, 0px))
             calc(48px + env(safe-area-inset-bottom, 0px))
             calc(20px + env(safe-area-inset-left, 0px));
    text-align: left;
  }
  .nf-title {
    margin: 0 0 8px;
    font-size: 23px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0, #f5f5f8);
  }
  .nf-body {
    margin: 0 0 20px;
    font-size: 14px;
    color: var(--ink-2, rgba(245, 245, 248, 0.64));
  }
  .nf-body code {
    font-family: var(--font-mono, ui-monospace, Menlo, monospace);
    font-size: 13px;
    color: var(--ink-1, rgba(245, 245, 248, 0.84));
  }
  .nf-link {
    color: var(--cwc-cobalt, #3b82f6);
    font-size: 14px;
    font-weight: 500;
    text-decoration: none;
  }
  .nf-link:hover { text-decoration: underline; }

  .ops-boot { min-height: 100dvh; background: var(--bg-0, #09090B); }
</style>
