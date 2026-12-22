<script>
  // One docket, one line tall. The stub says when; the end says how much and where it stands.
  //   <Slip when={timeParts(j.time)} title="Curtis Behn" sub="Windows, Priya" amount="$350" stamp={jobStamp(j)} onclick={() => openJob(j.id)} />
  import Stamp from './Stamp.svelte';
  let { copy = 'office', when = { big: '', small: '' }, title = '', sub = '', amount = '', stamp = null, done = false, onclick = null } = $props();
</script>
<button type="button" class="slip" class:is-done={done} data-copy={copy} {onclick}>
  <span class="sl-stub"><b>{when.big}</b>{#if when.small}<small>{when.small}</small>{/if}</span>
  <span class="sl-body"><b>{title}</b>{#if sub}<span>{sub}</span>{/if}</span>
  <span class="sl-end">{#if amount}<b>{amount}</b>{/if}{#if stamp}<Stamp {...stamp} />{/if}</span>
</button>
