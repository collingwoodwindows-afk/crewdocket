<script>
  import Icon from './Icon.svelte';
  let { current, waiting = 0 } = $props();
  const TABS = [
    { path: 'today', label: 'Today' },
    { path: 'approvals', label: 'Approvals' },
    { path: 'agents', label: 'Agents' },
    { path: 'talk', label: 'Talk' },
    { path: 'money', label: 'Money' }
  ];
</script>

<nav aria-label="Sections">
  {#each TABS as t (t.path)}
    <a href={'#/' + t.path} aria-current={current === t.path ? 'page' : undefined}>
      <Icon name={t.path} size={24} />
      {t.label}
      {#if t.path === 'approvals' && waiting > 0}<span class="count mono" aria-label={`${waiting} waiting`}>{waiting > 9 ? '9+' : waiting}</span>{/if}
    </a>
  {/each}
</nav>

<style>
  nav { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); background: var(--surface); border-top: 1px solid var(--line); padding: 6px 0 calc(6px + env(safe-area-inset-bottom)); }
  a { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; min-height: var(--target); font-size: 11px; line-height: 14px; font-weight: 500; color: var(--ink-muted); }
  a[aria-current='page'] { color: var(--bay); font-weight: 600; }
  .count { position: absolute; top: 2px; left: calc(50% + 6px); min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--buzz); color: var(--on-buzz); font-size: 11px; line-height: 18px; font-weight: 700; text-align: center; }
</style>
