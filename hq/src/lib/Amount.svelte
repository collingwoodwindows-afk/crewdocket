<script>
  // A dollar figure the way finance apps set it: the sign and cents lighter and smaller.
  let { value = 0, cents = false } = $props();
  const v = $derived(Number(value) || 0);
  const whole = $derived(Math.floor(Math.abs(v)).toLocaleString('en-CA'));
  const c = $derived(String(Math.round((Math.abs(v) % 1) * 100)).padStart(2, '0'));
</script>
<span class="amt">{#if v < 0}<span class="u">−</span>{/if}<span class="u">$</span>{whole}{#if cents}<span class="u c">.{c}</span>{/if}</span>
<style>
  .amt { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .u { font-size: .62em; font-weight: 550; opacity: .62; margin-right: .04em; vertical-align: .32em; }
  .c { margin: 0 0 0 .02em; }
</style>
