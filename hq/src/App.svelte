<script>
  import { hq, signOutNow } from './lib/hq.svelte.js';
  import Tabs from './lib/Tabs.svelte';
  import Login from './screens/Login.svelte';
  import Today from './screens/Today.svelte';
  import Approvals from './screens/Approvals.svelte';
  import Agents from './screens/Agents.svelte';
  import Talk from './screens/Talk.svelte';
  import Money from './screens/Money.svelte';
  import Plan from './screens/Plan.svelte';

  const SCREENS = { today: Today, approvals: Approvals, plan: Plan, agents: Agents, talk: Talk, money: Money };
  const read = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'today');
  let path = $state(read());
  $effect(() => {
    const on = () => { path = read(); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  });
  const Screen = $derived(SCREENS[path] || Today);
</script>

{#if !hq.ready}
  <p class="boot muted">Cullen HQ</p>
{:else if !hq.user}
  <Login />
{:else if hq.error && !hq.org}
  <main class="stop"><h1>Cullen HQ</h1><p>{hq.error}</p><button class="btn" type="button" onclick={signOutNow}>Sign out</button></main>
{:else}
  <Screen />
  <Tabs current={path === 'agents' ? 'today' : SCREENS[path] ? path : 'today'} waiting={hq.cards.length + hq.approvals.filter((c) => c.status === 'waiting').length} />
{/if}

<style>
  .boot { margin: 0; min-height: 100%; display: grid; place-items: center; font-weight: 600; }
  .stop { max-width: 420px; margin: 0 auto; padding: calc(env(safe-area-inset-top) + 72px) 16px; display: flex; flex-direction: column; gap: 16px; }
  .stop h1 { margin: 0; font-size: 34px; line-height: 38px; }
  .stop p { margin: 0; color: var(--ink-muted); }
</style>
