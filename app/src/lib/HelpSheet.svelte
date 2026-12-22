<script>
  // Help, where you are: the same guides as crewdocket.com/help (one source,
  // lib/help/articles.js). Opens on the guides for the screen you're on, a
  // search box finds the rest, and each guide ends with a button to the
  // screen it's about. "What's new" (lib/help/whatsNew.js) sits at the top
  // for the office. Mounted lazily by AuthedRoot on the first 'help:open'
  // ({ slug?, q?, view? }) — search, the menu under your initials, the sidebar.
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import MessageSam from './MessageSam.svelte';
  import { route, navigate } from './router.svelte.js';
  import { canManage } from './store.svelte.js';
  import { ARTICLES, GROUPS, FINDING, ROUTE_HELP, article, searchHelp, parts } from './help/articles.js';
  import { LATEST, byDay, dayLabel } from './help/whatsNew.js';

  /** @type {{ request: { slug?: string, q?: string, view?: string, n: number } }} */
  let { request } = $props();

  let open = $state(false);
  let slug = $state('');
  let view = $state('');   // '' (the guides) | 'news'
  let q = $state('');
  let topEl = $state(null);
  let seen = 0;

  $effect(() => {
    const r = request;
    if (!r || r.n === seen) return;
    seen = r.n;
    slug = article(r.slug) ? String(r.slug) : '';
    view = !slug && r.view === 'news' && canManage() ? 'news' : '';
    q = typeof r.q === 'string' ? r.q : '';
    open = true;
  });

  // What's new: the newest date the office has looked at, per device.
  const NEWS_KEY = 'crewdocket.newsSeen';
  let newsSeen = $state((() => { try { return localStorage.getItem(NEWS_KEY) || ''; } catch { return ''; } })());
  const newsUnseen = $derived(newsSeen < LATEST);
  $effect(() => {
    if (!open || view !== 'news' || newsSeen >= LATEST) return;
    try { localStorage.setItem(NEWS_KEY, LATEST); } catch { /* private window: the dot just stays */ }
    newsSeen = LATEST;
    window.dispatchEvent(new CustomEvent('help:news-seen'));
  });
  const days = byDay();

  // The crew see the guides about their side of the work.
  const visible = $derived(canManage() ? ARTICLES : ARTICLES.filter((a) => a.crew));
  const current = $derived(slug ? article(slug) : null);
  const here = $derived((ROUTE_HELP[route.pathname] || []).map(article).filter((a) => a && visible.includes(a)));
  const found = $derived(q.trim() ? searchHelp(q, 8).filter((a) => visible.includes(a)) : null);
  const related = $derived(current ? visible.filter((a) => a.group === current.group && a !== current) : []);

  function show(s, v = '') {
    slug = s;
    view = v;
    queueMicrotask(() => topEl?.scrollIntoView({ block: 'start' }));
  }
  function go(path) {
    open = false;
    navigate(path);
  }
  // Android Chrome's install offer, kept by main.js — one tap from the
  // home-screen guide instead of hunting through the browser's ⋮ menu.
  let canInstall = $state(typeof window !== 'undefined' && !!window.__cdInstall);
  async function install() {
    const ev = window.__cdInstall;
    if (!ev) return;
    try { await ev.prompt(); await ev.userChoice; } catch (_) {}
    window.__cdInstall = null;
    canInstall = false;
  }
</script>

{#snippet text(s)}{#each parts(s) as p, i (i)}{#if p.b}<b>{p.t}</b>{:else}{p.t}{/if}{/each}{/snippet}

{#snippet list(items)}
  <ul class="hp-list">
    {#each items as a (a.slug)}
      <li>
        <button type="button" class="hp-row" onclick={() => show(a.slug)}>
          <span class="hp-row-text"><span class="hp-t">{a.title}</span><span class="hp-s">{a.summary}</span></span>
          <Icon name="chevron-right" size={14} />
        </button>
      </li>
    {/each}
  </ul>
{/snippet}

<Modal bind:open title={current ? current.title : view === 'news' ? 'What’s new' : 'Help'} size="md" onclose={() => (open = false)}>
  {#snippet children()}
    <div class="hp" bind:this={topEl}>
      {#if current}
        <button type="button" class="hp-back" onclick={() => show('')}><Icon name="arrow-left" size={13} /> All help</button>
        <p class="hp-sum">{current.summary}</p>
        <ol class="hp-steps">
          {#each current.steps as s, i (i)}<li>{@render text(s)}</li>{/each}
        </ol>
        {#each current.tips as t, i (i)}<p class="hp-tip">{@render text(t)}</p>{/each}
        {#if current.slug === 'home-screen' && canInstall}
          <button type="button" class="hp-open hp-install" onclick={install}><Icon name="smartphone" size={13} /> Install CrewDocket on this phone</button>
        {/if}
        {#if current.open && current.open.path.split('?')[0] !== route.pathname}
          <button type="button" class="hp-open" onclick={() => go(current.open.path)}>{current.open.label} <Icon name="arrow-right" size={13} /></button>
        {/if}
        {#if related.length}
          <p class="hp-h">More in {current.group}</p>
          {@render list(related)}
        {/if}
      {:else if view === 'news'}
        <button type="button" class="hp-back" onclick={() => show('')}><Icon name="arrow-left" size={13} /> All help</button>
        {#each days as d (d.date)}
          <p class="hp-h">{dayLabel(d.date)}</p>
          <ul class="hp-news">
            {#each d.items as u (u.title)}
              <li>
                <p class="hp-nt">{u.title}</p>
                <p class="hp-nb">{u.body}</p>
                {#if u.help && article(u.help)}
                  <button type="button" class="hp-more" onclick={() => show(u.help)}>How it works <Icon name="arrow-right" size={12} /></button>
                {/if}
              </li>
            {/each}
          </ul>
        {/each}
      {:else}
        <label class="hp-search">
          <Icon name="search" size={14} />
          <input type="search" bind:value={q} placeholder="Search help" aria-label="Search help" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" />
        </label>
        {#if found}
          {#if found.length}
            {@render list(found)}
          {:else}
            <p class="hp-none">No guide on that yet.</p>
          {/if}
        {:else}
          {#if canManage()}
            <button type="button" class="hp-newsrow" onclick={() => show('', 'news')}>
              <Icon name="bell" size={14} />
              <span class="hp-row-text"><span class="hp-t">What’s new</span><span class="hp-s">Latest: {dayLabel(LATEST)}</span></span>
              {#if newsUnseen}<span class="hp-dot" title="Something new"></span>{/if}
              <Icon name="chevron-right" size={14} />
            </button>
          {/if}
          {#if here.length}
            <p class="hp-h">For this screen</p>
            {@render list(here)}
          {/if}
          {#each GROUPS as g (g)}
            {@const items = visible.filter((a) => a.group === g && !here.includes(a))}
            {#if items.length}
              <p class="hp-h">{g}</p>
              {@render list(items)}
            {/if}
          {/each}
          {#if canManage()}<p class="hp-find">{@render text(FINDING)}</p>{/if}
        {/if}
      {/if}
      <MessageSam />
      <p class="hp-contact">Or email <a href="mailto:crewdocket@gmail.com">crewdocket@gmail.com</a>.</p>
    </div>
  {/snippet}
</Modal>

<style>
  .hp { display: flex; flex-direction: column; gap: 10px; scroll-margin-top: 80px; }
  .hp-search { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 12px; border: 1px solid var(--line-2); border-radius: var(--r-sm); background: var(--bg-0); color: var(--ink-3); }
  .hp-search:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .hp-search input { flex: 1; min-width: 0; border: 0; background: none; font: inherit; font-size: 16px; color: var(--ink-0); outline: none; padding: 10px 0; }
  .hp-h { margin: 8px 0 0; font-size: var(--t-sm); font-weight: 600; color: var(--ink-3); }
  .hp-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border: 1px solid var(--line-2); border-radius: var(--r-md); overflow: hidden; }
  .hp-list li + li { border-top: 1px solid var(--line-2); }
  .hp-row { appearance: none; width: 100%; display: flex; align-items: center; gap: 10px; padding: 12px 14px; background: none; border: 0; font: inherit; text-align: left; color: var(--ink-3); cursor: pointer; min-height: 52px; }
  .hp-row:hover { background: var(--bg-1); }
  .hp-row:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .hp-row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .hp-t { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .hp-s { font-size: var(--t-xs); color: var(--ink-2); line-height: 1.45; }
  .hp-back { appearance: none; align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; background: none; border: 0; padding: 4px 0; font: inherit; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer; min-height: 36px; }
  .hp-back:hover { color: var(--ink-0); }
  .hp-sum { margin: 0; font-size: var(--t-md, 16px); line-height: 1.5; color: var(--ink-1); }
  .hp-steps { margin: 4px 0 0; padding: 0; list-style: none; counter-reset: step; display: flex; flex-direction: column; gap: 12px; }
  .hp-steps li { counter-increment: step; position: relative; padding-left: 34px; font-size: var(--t-sm); line-height: 1.6; color: var(--ink-1); }
  .hp-steps li::before { content: counter(step); position: absolute; left: 0; top: 1px; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: var(--t-label); font-weight: 600; color: var(--ink-0); background: var(--bg-2, var(--bg-1)); border: 1px solid var(--line-2); font-variant-numeric: tabular-nums; }
  .hp-steps b, .hp-tip b, .hp-find b { color: var(--ink-0); font-weight: 600; }
  .hp-tip { margin: 2px 0 0; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-1); font-size: var(--t-sm); line-height: 1.55; color: var(--ink-2); }
  .hp-open { appearance: none; align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; margin-top: 4px; padding: 10px 14px; min-height: 44px; border-radius: var(--r-sm); border: 1px solid var(--line-2); background: var(--bg-1); font: inherit; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); cursor: pointer; }
  .hp-open:hover { border-color: var(--ink-3); }
  .hp-install { background: var(--cwc-cobalt); border-color: transparent; color: #fff; }
  .hp-install:hover { filter: brightness(1.08); border-color: transparent; }
  .hp-none, .hp-find { margin: 4px 0 0; font-size: var(--t-sm); line-height: 1.55; color: var(--ink-2); }
  .hp-contact { margin: 10px 0 0; font-size: var(--t-xs); color: var(--ink-3); }
  .hp-newsrow { appearance: none; display: flex; align-items: center; gap: 10px; width: 100%; padding: 12px 14px; min-height: 52px; border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); font: inherit; text-align: left; color: var(--ink-3); cursor: pointer; }
  .hp-newsrow:hover { border-color: var(--ink-3); }
  .hp-newsrow:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .hp-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--cwc-cobalt-2); flex: none; }
  .hp-news { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 14px; }
  .hp-news li { display: flex; flex-direction: column; gap: 3px; padding-left: 12px; border-left: 2px solid var(--line-2); }
  .hp-nt { margin: 0; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .hp-nb { margin: 0; font-size: var(--t-sm); line-height: 1.55; color: var(--ink-2); }
  .hp-more { appearance: none; align-self: flex-start; display: inline-flex; align-items: center; gap: 5px; background: none; border: 0; padding: 4px 0; min-height: 32px; font: inherit; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2); cursor: pointer; }
  .hp-contact a { color: var(--cwc-cobalt-2); }
</style>
