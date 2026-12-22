<script>
  // The full docket. One job, one docket.
  //   copy     office | customer | crew: the colour of the sheet (who sees it)
  //   when/day the stub: "9:00 am", "Tuesday, December 22"
  //   no       "Job 5106"
  //   stamp    { label, tone } from docket.js
  //   boxes    [{ label, value, sub?, w: 2|3|4|6, code?, big?, onclick? }]: the form
  //   note     { label, text, copy }: a line written across it, in the colour of who reads it
  //   actions  snippet: buttons along the bottom
  import Stamp from './Stamp.svelte';
  let { copy = 'office', when = '', day = '', no = '', stamp = null, boxes = [], note = null, label = '', actions = null, children = null } = $props();
</script>
<article class="docket" data-copy={copy} aria-label={label || no || undefined}>
  <header class="dk-stub">
    {#if when}<b class="dk-when">{when}</b>{/if}
    {#if stamp}<Stamp {...stamp} />{/if}
    {#if day}<span class="dk-day">{day}</span>{/if}
    {#if no}<span class="dk-no">{no}</span>{/if}
  </header>
  {#if boxes.length}
    <dl class="form" class:last={!note && !actions && !children}>
      {#each boxes as b (b.label)}
        <div class="box w{b.w || 3}">
          <dt>{b.label}</dt>
          <dd class:big={b.big}>{#if b.onclick}<button type="button" class="linkish" onclick={b.onclick}>{b.value}</button>{:else}{b.value}{/if}
            {#if b.sub}<span class="bs" class:code={b.code}>{b.sub}</span>{/if}</dd>
        </div>
      {/each}
    </dl>
  {/if}
  {#if note?.text}<p class="note" data-copy={note.copy || 'crew'}><span class="bl">{note.label}</span>{note.text}</p>{/if}
  {@render children?.()}
  {#if actions}<div class="dk-acts">{@render actions()}</div>{/if}
</article>
