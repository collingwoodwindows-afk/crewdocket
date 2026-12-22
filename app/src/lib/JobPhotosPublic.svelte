<script>
  // "Photos from the job" on the customer's invoice page — and, given `job`,
  // for one finished visit on their customer page: the crew's before-and-after
  // shots, fetched through sharePhotos with the page's own link
  // (functions/share-photos-fns.js). Renders nothing until there are photos —
  // the office preview, a hidden set and an empty job all stay quiet, except
  // that a visit opened on purpose says when it has none (`onempty`).
  import { onMount } from 'svelte';
  import { fnUrl, shareTokenFromLocation } from './env.js';
  import Icon from './Icon.svelte';

  /** @type {{ enabled?: boolean, job?: string|null, label?: string, onempty?: (() => void) | null }} */
  let { enabled = false, job = null, label = 'Photos from the job', onempty = null } = $props();

  let photos = $state(/** @type {Array<{url: string, w: number, h: number, caption: string}>} */ ([]));
  let open = $state(-1);

  onMount(() => {
    const token = shareTokenFromLocation();
    if (!enabled || !(job == null ? /^inv_/ : /^hub_/).test(token)) return;
    let gone = false;
    fetch(fnUrl('sharePhotos'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job == null ? { token } : { token, job }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (gone) return;
        photos = j && Array.isArray(j.photos) ? j.photos.filter((p) => p && typeof p.url === 'string' && /^https?:\/\//.test(p.url)) : [];
        if (!photos.length && onempty) onempty();
      })
      .catch(() => { if (!gone && onempty) onempty(); });
    return () => { gone = true; };
  });

  function onkey(e) {
    if (open < 0) return;
    if (e.key === 'Escape') open = -1;
    else if (e.key === 'ArrowRight') open = (open + 1) % photos.length;
    else if (e.key === 'ArrowLeft') open = (open - 1 + photos.length) % photos.length;
  }
</script>

<svelte:window onkeydown={onkey} />

{#if photos.length}
  <section class="jp" aria-label={label}>
    <p class="jp-label">{label} <span class="jp-n">{photos.length}</span></p>
    <div class="jp-grid">
      {#each photos as p, i (p.url)}
        <button type="button" class="jp-tile" onclick={() => (open = i)} aria-label="Open photo {i + 1} of {photos.length}{p.caption ? ': ' + p.caption : ''}">
          <img src={p.url} alt={p.caption || `Job photo ${i + 1}`} loading="lazy" decoding="async"
            width={p.w || undefined} height={p.h || undefined} />
        </button>
      {/each}
    </div>
  </section>

  {#if open >= 0 && photos[open]}
    <div class="jp-view" role="dialog" aria-modal="true" aria-label="Photo {open + 1} of {photos.length}">
      <button type="button" class="jp-scrim" aria-label="Close" onclick={() => (open = -1)}></button>
      <figure class="jp-fig">
        <img src={photos[open].url} alt={photos[open].caption || `Job photo ${open + 1}`} />
        <figcaption>{photos[open].caption || ''}<span class="jp-count">{open + 1} / {photos.length}</span></figcaption>
      </figure>
      <button type="button" class="jp-btn jp-close" aria-label="Close" onclick={() => (open = -1)}><Icon name="close" size={18} /></button>
      {#if photos.length > 1}
        <button type="button" class="jp-btn jp-prev" aria-label="Previous photo" onclick={() => (open = (open - 1 + photos.length) % photos.length)}><Icon name="arrow-left" size={20} /></button>
        <button type="button" class="jp-btn jp-next" aria-label="Next photo" onclick={() => (open = (open + 1) % photos.length)}><Icon name="arrow-right" size={20} /></button>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .jp { padding-top: var(--s-4); margin-top: var(--s-3); border-top: 1px solid var(--line); break-inside: avoid; }
  .jp-label { font-size: var(--t-label); color: var(--ink-3); letter-spacing: 0.01em; font-weight: 600; margin: 0 0 var(--s-2); display: flex; gap: 6px; align-items: baseline; }
  .jp-n { font-weight: 500; }
  .jp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 6px; }
  .jp-tile { appearance: none; border: 0; padding: 0; margin: 0; background: var(--bg-2, #222); border-radius: var(--r-lg); overflow: hidden; aspect-ratio: 1; cursor: zoom-in; }
  .jp-tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .jp-view { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; }
  .jp-scrim { position: absolute; inset: 0; border: 0; padding: 0; background: rgba(15, 23, 42, 0.528); cursor: zoom-out; }
  .jp-fig { position: relative; margin: 0; max-width: min(96vw, 1400px); max-height: 88vh; display: flex; flex-direction: column; align-items: center; gap: 8px; pointer-events: none; }
  .jp-fig img { max-width: 100%; max-height: 80vh; object-fit: contain; border-radius: 6px; pointer-events: auto; }
  .jp-fig figcaption { color: rgba(15, 23, 42, 0.82); font-size: 14px; display: flex; gap: 12px; align-items: baseline; }
  .jp-count { color: rgba(15, 23, 42, 0.55); font-variant-numeric: tabular-nums; }
  .jp-btn { position: absolute; width: 44px; height: 44px; border-radius: 50%; border: 0; background: rgba(15, 23, 42, 0.144); color: #fff; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
  .jp-btn:hover { background: rgba(15, 23, 42, 0.264); }
  .jp-close { top: max(12px, env(safe-area-inset-top)); right: 12px; }
  .jp-prev { left: 10px; top: 50%; transform: translateY(-50%); }
  .jp-next { right: 10px; top: 50%; transform: translateY(-50%); }
  @media print { .jp-view { display: none; } .jp-grid { grid-template-columns: repeat(4, 1fr); } }
</style>
