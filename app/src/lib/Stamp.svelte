<script>
  // Where a docket stands. Get label + tone from docket.js (jobStamp & co).
  // big: the one stamp on a full docket. lands: plays once when the state changes in front of you.
  let { label = '', tone = '', big = false, lands = false } = $props();
</script>
{#if label}<span class="stamp" class:big class:lands data-tone={tone || undefined}>{label}</span>{/if}
