<script>
  import Skeleton from './Skeleton.svelte';

  // The list shape while a list is still loading. One ruled column of rows,
  // each row a grid of <Skeleton> cells on the same column widths the loaded
  // row will use, so the loading shape and the loaded shape occupy the same
  // space and nothing reflows when the data lands. A live status line says
  // "loading" out loud for a screen reader instead of leaving silence, and
  // for the eye, because a pulse alone implies progress that on rural cell
  // may not be happening.
  //
  //   <ListSkeleton rows={4} cols={['44px', '1fr', '72px']} note="Loading jobs" />
  //
  // `cols` are CSS grid tracks; the first `fr` cell renders as a two-bar
  // stack (title + subline), every other cell as one bar sized to its track.
  let {
    rows = 3,
    cols = ['44px', '1fr', '72px'],
    note = 'Loading'
  } = $props();

  const template = $derived(cols.join(' '));
  const stackAt = $derived(Math.max(0, cols.findIndex((c) => /fr$/.test(String(c)))));

  // Rows fade down the stack so the shape reads as a list running off the
  // bottom rather than a solid block. Floored, not linear: past eight rows a
  // raw 1 - r*0.12 goes to zero and then negative, and CSS clamps that to an
  // invisible row — a caller asking for twelve rows would get eight.
  const rowFade = (r) => Math.max(0.4, 1 - r * 0.12);
</script>

<div class="lsk" role="status" aria-live="polite" aria-busy="true">
  <ul class="lsk-rows" style="--lsk-cols: {template}">
    {#each Array.from({ length: rows }) as _, r (r)}
      <li class="lsk-row" style="opacity: {rowFade(r)}">
        {#each cols as c, i (i)}
          {#if i === stackAt}
            <span class="lsk-stack">
              <Skeleton h="10px" w={r % 2 === 0 ? '58%' : '44%'} />
              <Skeleton h="8px" w={r % 2 === 0 ? '32%' : '40%'} />
            </span>
          {:else}
            <Skeleton h="10px" w="100%" />
          {/if}
        {/each}
      </li>
    {/each}
  </ul>
  {#if note}
    <p class="lsk-note">{note}…</p>
  {/if}
</div>

<style>
  .lsk { min-width: 0; }
  .lsk-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .lsk-row {
    display: grid;
    grid-template-columns: var(--lsk-cols);
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    min-height: 62px;
    border-bottom: 1px solid var(--panel-line);
  }
  .lsk-row:last-child { border-bottom: none; }
  .lsk-stack { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
  .lsk-note {
    margin: 0;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding: var(--s-3) var(--s-4) 0;
  }
  @media (max-width: 560px) {
    .lsk-row { padding: var(--s-3) var(--s-2); gap: var(--s-2); }
    .lsk-note { padding-left: var(--s-2); padding-right: var(--s-2); }
  }
</style>
