<script>
  /* An empty state in this console is a statement about the WORLD or a
     statement about the WIRING, and those are two different actions:

       "no tenants yet"                       → provision one
       "the registry is not connected"        → deploy CP-1
       "no support session is open"           → the correct resting state
       "nothing matched that filter"          → clear the filter

     A generic "nothing here" collapses all four into a shrug. So `kind` is
     required and it decides the dot: `world` and `resting` are neutral facts,
     `wiring` is a defect and reads as one. Nothing here is illustrated —
     an empty console screen is not an opportunity for a drawing. */
  let { kind = 'world', title, body = '', action = null } = $props();

  const tone = $derived(kind === 'wiring' ? 'warning' : 'muted');
</script>

<div class="ops-empty" data-kind={kind}>
  <span class="e-head">
    <span class="ops-dot" data-tone={tone} aria-hidden="true"></span>
    <span class="ops-empty-title">{title}</span>
  </span>
  {#if body}<p class="ops-empty-body">{body}</p>{/if}
  {#if action}<div class="e-act">{@render action()}</div>{/if}
</div>

<style>
  .e-head { display: inline-flex; align-items: center; gap: var(--ops-s-2); }
  .e-act { margin-top: var(--ops-s-2); }
</style>
