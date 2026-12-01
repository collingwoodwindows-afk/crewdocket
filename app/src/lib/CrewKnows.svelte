<script>
  // CrewKnows — the access + pet facts the brain saved onto a client, shown
  // wherever a job appears so the crew never shows up guessing how to get in
  // or what's behind the fence. Populated by ThreadIntel's "Save to profile"
  // (store.addClientKnowledge); silent when a client has nothing on file.
  import Icon from './Icon.svelte';
  let { client = null, max = 2 } = $props();
  // Tapping the overflow chip lifts the cap for this row only. `max` is a
  // $props() value and cannot be reassigned in Svelte 5, so the visible cap
  // is a derived number and the prop stays untouched.
  let expanded = $state(false);
  const eff = $derived(expanded ? Infinity : max);
  // Dedupe on read: the chips are keyed by their fact text, so the same note
  // saved twice (a double-tap in ThreadIntel) would be a duplicate-key crash
  // in every row this client appears on — and would burn two of the `max`
  // visible slots saying one thing.
  const access = $derived(Array.isArray(client?.access) ? [...new Set(client.access)] : []);
  const pets   = $derived(Array.isArray(client?.pets)   ? [...new Set(client.pets)]   : []);
  const show   = $derived(access.length > 0 || pets.length > 0);

  // Anything past `max` used to vanish with no trace. On a row about how to
  // get into someone's yard, the third fact is as likely to be the gate code
  // as the first — a crew member standing at the fence had no way to know
  // more existed. The overflow chip counts what's hidden and carries the
  // full text, and the whole strip's title always lists everything. The chip
  // is a real button: a title tooltip does not exist under a thumb, and the
  // crew member standing at the fence is on a phone. Both the tap AND the
  // keystroke stop at the chip — every row that mounts this is itself a
  // role=button with an activate handler, so an un-stopped Enter would expand
  // the strip and open the drill on top of it.
  const hidden = $derived([...access.slice(eff), ...pets.slice(eff)]);
  const allText = $derived([
    ...access.map(a => 'Access: ' + a),
    ...pets.map(p => 'Pet on site: ' + p)
  ].join(' · '));
</script>

{#if show}
  <span class="crew-knows" title={allText}>
    {#each access.slice(0, eff) as a (a)}<span class="ck ck-access" title="Access: {a}"><Icon name="pin" size={9} />{a}</span>{/each}
    {#each pets.slice(0, eff) as p (p)}<span class="ck ck-pet" title="Pet on site: {p}">{p}</span>{/each}
    {#if hidden.length > 0}
      <button
        type="button"
        class="ck ck-more"
        aria-label="Show {hidden.length} more crew {hidden.length === 1 ? 'fact' : 'facts'}"
        onclick={(e) => { e.stopPropagation(); expanded = true; }}
        onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
      >+{hidden.length} more</button>
    {/if}
  </span>
{/if}

<style>
  .crew-knows { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; min-width: 0; }
  .ck {
    display: inline-flex; align-items: center; gap: 3px;
    font-size: var(--t-xs); font-weight: 600;
    padding: 2px 8px; border-radius: var(--r-sm);
    max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .ck-access { color: var(--ink-1); background: var(--bg-3); border: 1px solid var(--line); }
  .ck-pet { color: var(--ink-1); background: var(--bg-3); border: 1px solid var(--line); text-transform: capitalize; }
  /* Overflow counter — neutral, so it never competes with the facts it's
     standing in for. */
  .ck-more {
    color: var(--ink-3); background: rgba(15, 23, 42, 0.048); border: 1px solid var(--line);
    /* It is a <button> now, so it must be told to keep the chip's type and
       box; buttons inherit neither font-family nor line-height. */
    appearance: none;
    font-family: inherit;
    line-height: inherit;
    cursor: pointer;
  }
  /* Phones: the fact chip may use the whole column before truncating —
     a fixed 210px clip wasted readable width in the narrow job row (and the
     title tooltip that reveals the rest doesn't exist on touch). */
  @media (max-width: 720px) {
    .crew-knows { display: flex; }
    /* A truncated gate code wraps instead of hiding behind a tooltip that
       does not exist on touch. */
    .ck { max-width: 100%; white-space: normal; }
    .ck-more { min-height: 44px; }
  }
</style>
