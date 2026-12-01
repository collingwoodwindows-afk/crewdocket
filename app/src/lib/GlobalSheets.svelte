<script>
  // Day sheet and Chase queue, openable from anywhere in the v2 layout
  // ('open:daysheet' / 'open:chasequeue' — the + New menu, the command
  // palette, the assistant). They used to live inside the old calendar page,
  // so on the new screens those doors went nowhere. Loaded on first open.
  import { onMount } from 'svelte';
  import { canManage } from './store.svelte.js';
  import { todayISO } from './format.js';
  import ClientPickSheet from './ClientPickSheet.svelte';

  let dayOpen = $state(false);
  let chaseOpen = $state(false);
  let date = $state(todayISO());
  let DaySheet = $state(null);
  let ChaseQueue = $state(null);
  // Tomorrow board ('open:nightboard'): who's confirmed for tomorrow, who
  // still needs the confirmation text, weather risk. Was on the old dashboard.
  let nightOpen = $state(false);
  let NightBoard = $state(null);

  onMount(() => {
    const onDay = async (e) => {
      date = e?.detail?.date || todayISO();
      DaySheet ??= (await import('./DaySheet.svelte')).default;
      dayOpen = true;
    };
    const onChase = async () => {
      if (!canManage()) return;
      ChaseQueue ??= (await import('./ChaseQueue.svelte')).default;
      chaseOpen = true;
    };
    const onNight = async () => {
      if (!canManage()) return;
      NightBoard ??= (await import('./NightBoard.svelte')).default;
      nightOpen = true;
    };
    window.addEventListener('open:nightboard', onNight);
    window.addEventListener('open:daysheet', onDay);
    window.addEventListener('open:chasequeue', onChase);
    return () => { window.removeEventListener('open:daysheet', onDay); window.removeEventListener('open:chasequeue', onChase); window.removeEventListener('open:nightboard', onNight); };
  });
</script>

<ClientPickSheet />
{#if DaySheet}<DaySheet {date} bind:open={dayOpen} />{/if}
{#if ChaseQueue}<ChaseQueue bind:open={chaseOpen} />{/if}
{#if NightBoard}<NightBoard bind:open={nightOpen} />{/if}
