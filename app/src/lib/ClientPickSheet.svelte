<script>
  // "Who's it for?" — the first step of New invoice / New quote. Opened with
  //   window.dispatchEvent(new CustomEvent('pick:client', { detail: { title, onpick } }))
  // onpick(client) gets the chosen client, { id: null } for "No client yet",
  // or null if the sheet was closed (cancelled).
  // Before this, both buttons made an empty $0 draft straight away and dropped
  // you on a screen whose main button was "Mark paid".
  import { onMount, tick } from 'svelte';
  import { store } from './store.svelte.js';
  import Modal from './Modal.svelte';

  let open = $state(false);
  let title = $state('Who is it for?');
  let q = $state('');
  let onpick = null;
  let input = $state(null);

  onMount(() => {
    const h = async (e) => {
      title = e?.detail?.title || 'Who is it for?';
      onpick = e?.detail?.onpick || null;
      q = '';
      open = true;
      await tick();
      setTimeout(() => input?.focus(), 60);
    };
    window.addEventListener('pick:client', h);
    return () => window.removeEventListener('pick:client', h);
  });

  const digits = (s) => String(s || '').replace(/\D/g, '');
  const list = $derived.by(() => {
    const all = (store.clients || []).filter((c) => !c.archived && !c.deletedAt);
    const t = q.trim().toLowerCase();
    if (!t) {
      // Most recently touched first — the one you just worked for is the one you're billing.
      return [...all].sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))).slice(0, 8);
    }
    const d = digits(t);
    return all.filter((c) =>
      String(c.name || '').toLowerCase().includes(t) ||
      String(c.address || '').toLowerCase().includes(t) ||
      String(c.email || '').toLowerCase().includes(t) ||
      (d.length >= 3 && digits(c.phone).includes(d))
    ).slice(0, 12);
  });

  // Closed without picking (X, swipe down, Esc) = cancelled: answer null so
  // the caller stops instead of waiting forever.
  $effect(() => {
    if (!open && onpick) { const fn = onpick; onpick = null; fn(null); }
  });

  function choose(c) {
    open = false;
    const fn = onpick; onpick = null;
    // Let the sheet finish closing (it pops its own history entry) before the
    // caller opens the invoice/quote, or that pop would close the new one too.
    setTimeout(() => fn?.(c), 350);
  }
</script>

<Modal bind:open {title} size="md">
  <input class="cps-q" type="search" bind:this={input} bind:value={q} placeholder="Search name, phone, address…" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search"
    onkeydown={(e) => { if (e.key === 'Enter' && list.length) { e.preventDefault(); choose(list[0]); } }} />
  {#if !q.trim() && list.length}<p class="cps-h">Recent</p>{/if}
  <ul class="cps-list">
    {#each list as c (c.id)}
      <li><button type="button" class="cps-row" onclick={() => choose(c)}>
        <b>{c.name || c.phone || 'Unnamed'}</b>
        {#if c.address || c.phone}<small>{c.address || c.phone}</small>{/if}
      </button></li>
    {:else}
      <li class="cps-none">Nobody matches “{q}”.</li>
    {/each}
  </ul>
  <button type="button" class="cps-skip" onclick={() => choose({ id: null })}>No client yet — start blank</button>
</Modal>

<style>
  .cps-q { width: 100%; min-height: 48px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--v2-line, #e2e8f0); background: var(--v2-soft, #f1f5f9); font: inherit; font-size: 16px; color: var(--v2-ink, #0f172a); box-sizing: border-box; }
  .cps-q:focus { outline: 2px solid var(--v2-brand, #059669); outline-offset: 1px; background: var(--v2-bg, #fff); }
  .cps-h { margin: 14px 2px 4px; font-size: 12px; font-weight: 600; color: var(--v2-mute, #64748b); }
  .cps-list { list-style: none; margin: 6px 0 0; padding: 0; display: grid; }
  .cps-row { all: unset; box-sizing: border-box; width: 100%; display: grid; gap: 2px; padding: 12px 4px; min-height: 52px; border-bottom: 1px solid var(--v2-line, #e2e8f0); cursor: pointer; }
  .cps-row b { font-size: 15px; font-weight: 600; color: var(--v2-ink, #0f172a); }
  .cps-row small { font-size: 13px; color: var(--v2-mute, #64748b); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cps-row:focus-visible { outline: 2px solid var(--v2-brand, #059669); border-radius: 8px; }
  .cps-none { padding: 14px 4px; color: var(--v2-mute, #64748b); }
  .cps-skip { all: unset; display: block; margin-top: 12px; padding: 12px 4px; min-height: 44px; box-sizing: border-box; color: var(--v2-brand, #047857); font-weight: 600; cursor: pointer; }
</style>
